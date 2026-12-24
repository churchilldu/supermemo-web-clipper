#!/usr/bin/env python3
"""Localize remote images of WeChat article elements in a SuperMemo collection.

WeChat articles copied out of a browser into SuperMemo contain two kinds of
broken <img> tags:

* lazy-loaded images whose `src` is a `data:image/svg+xml` placeholder and whose
  real address is only in `data-src` (SuperMemo's HTML component uses the old
  Internet Explorer engine, which neither runs WeChat's lazy-load script nor
  supports those SVG data URIs);
* remote https://mmbiz.qpic.cn URLs that fail inside SuperMemo's embedded IE
  (or are blocked later by WeChat's hotlink protection, or simply disappear).

This script downloads every remote image of an element into
    <collection>/elements/wechat_images/<element>/<digest>.<ext>
and rewrites the <img> tags to SuperMemo's portable local form
    src="file:///[PrimaryStorage]wechat_images/<element>/<digest>.<ext>"

Run it with SuperMemo closed (or at least not showing the edited elements).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import html
import io
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
ATTR_RE = re.compile(r'([A-Za-z0-9_:\-]+)\s*=\s*"([^"]*)"')
ELEMENT_FILE_RE = re.compile(r"^(\d+)\.[Hh][Tt][Mm][Ll]?$")


def element_number(path: str) -> int:
    return int(os.path.splitext(os.path.basename(path))[0])


def find_element_file(elements_dir: str, number: int) -> str:
    for directory, _, files in os.walk(elements_dir):
        for name in files:
            stem, ext = os.path.splitext(name)
            if stem == str(number) and ext.lower() in (".htm", ".html"):
                return os.path.join(directory, name)
    raise FileNotFoundError(f"element {number} not found under {elements_dir}")


def pick_image_url(tag: str) -> str | None:
    attrs = {key.lower(): html.unescape(value) for key, value in ATTR_RE.findall(tag)}
    for key in ("data-src", "src"):
        url = attrs.get(key, "").strip()
        if url.startswith("//"):
            url = "https:" + url
        if url.startswith(("http://", "https://")):
            return url.split("#", 1)[0]
    return None


def download(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            last_error = error
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"download failed for {url}: {last_error}")


def looks_like_wechat_placeholder(data: bytes) -> bool:
    return len(data) < 3000 and data[:2] == b"\xff\xd8"


def fetch_image(url: str) -> bytes:
    data = download(url)
    if looks_like_wechat_placeholder(data):
        request = urllib.request.Request(
            url,
            headers={"User-Agent": USER_AGENT, "Referer": "https://mp.weixin.qq.com/"},
        )
        with urllib.request.urlopen(request, timeout=45) as response:
            data = response.read()
    return data


def sniff_extension(data: bytes) -> str:
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return ".gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[:2] == b"BM":
        return ".bmp"
    raise ValueError("unrecognized image format")


def convert_webp(data: bytes) -> tuple[bytes, str]:
    try:
        from PIL import Image
    except ImportError as error:
        raise RuntimeError("Pillow is required to convert WebP images") from error
    image = Image.open(io.BytesIO(data))
    output = io.BytesIO()
    if image.mode in ("RGBA", "LA", "P"):
        image.save(output, format="PNG")
        return output.getvalue(), ".png"
    image.convert("RGB").save(output, format="JPEG", quality=92)
    return output.getvalue(), ".jpg"


def normalise_image(data: bytes) -> tuple[bytes, str]:
    extension = sniff_extension(data)
    if extension == ".webp":
        return convert_webp(data)
    if extension == ".bmp":
        from PIL import Image

        image = Image.open(io.BytesIO(data))
        output = io.BytesIO()
        image.save(output, format="PNG")
        return output.getvalue(), ".png"
    return data, extension


def store_image(image: tuple[bytes, str], collection_dir: str, element: int, url: str) -> str:
    data, extension = image
    digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:10]
    relative = f"wechat_images/{element}/{digest}{extension}"
    destination = os.path.join(collection_dir, "elements", *relative.split("/"))
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    with open(destination, "wb") as handle:
        handle.write(data)
    return relative


def rewrite_tags(text: str, element: int, images: dict[str, tuple[bytes, str] | None]) -> tuple[str, int, list[str]]:
    tags = IMG_TAG_RE.findall(text)
    missing: list[str] = []
    replaced = 0
    for tag in tags:
        url = pick_image_url(tag)
        if url is None:
            continue
        image = images.get(url)
        if image is None:
            missing.append(url)
            continue
        local = f'file:///[PrimaryStorage]{image[0]}'
        new_tag = f'<img src="{local}" style="max-width:100%;height:auto">'
        text = text.replace(tag, new_tag, 1)
        replaced += 1
    return text, replaced, missing


def fix_elements(collection_dir: str, numbers: list[int], workers: int) -> int:
    elements_dir = os.path.join(collection_dir, "elements")
    files = {number: find_element_file(elements_dir, number) for number in numbers}
    texts: dict[int, str] = {}
    had_bom: dict[int, bool] = {}
    url_to_element: dict[str, int] = {}
    for number, path in files.items():
        raw = open(path, "rb").read()
        had_bom[number] = raw.startswith(b"\xef\xbb\xbf")
        text = raw.decode("utf-8-sig")
        texts[number] = text
        for tag in IMG_TAG_RE.findall(text):
            url = pick_image_url(tag)
            if url:
                url_to_element.setdefault(url, number)
    print(f"elements: {len(files)}, unique images: {len(url_to_element)}", flush=True)

    fetched: dict[str, tuple[bytes, str] | None] = {}
    failures: dict[str, str] = {}
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(fetch_image, url): url for url in url_to_element}
        for future in concurrent.futures.as_completed(futures):
            url = futures[future]
            done += 1
            try:
                fetched[url] = normalise_image(future.result())
            except Exception as error:  # noqa: BLE001 - report and keep original tag
                fetched[url] = None
                failures[url] = str(error)
            if done % 25 == 0 or done == len(futures):
                print(f"downloaded {done}/{len(futures)}", flush=True)

    total_replaced = 0
    skipped: list[str] = []
    for number, path in files.items():
        text = texts[number]
        images: dict[str, tuple[bytes, str] | None] = {}
        for url in {pick_image_url(tag) for tag in IMG_TAG_RE.findall(text)}:
            if not url:
                continue
            image = fetched.get(url)
            if image is None:
                continue
            stored = store_image(image, collection_dir, number, url)
            images[url] = (stored, image[1])
        text, replaced, missing = rewrite_tags(text, number, images)
        if replaced == 0:
            continue
        backup = path + ".wechatfix.bak"
        if not os.path.exists(backup):
            shutil.copyfile(path, backup)
        with open(path, "wb") as handle:
            if had_bom[number]:
                handle.write(b"\xef\xbb\xbf")
            handle.write(text.encode("utf-8"))
        total_replaced += replaced
        skipped.extend(missing)
        print(f"element {number}: {replaced} images localized", flush=True)

    print(f"done: {total_replaced} <img> tags localized in {len(files)} elements")
    if failures or skipped:
        print(f"failed to download {len(failures)} urls ({len(set(skipped))} tags left as-is)")
        for url, reason in list(failures.items())[:15]:
            print(f"  FAIL {url}\n       {reason}")
    return 0


def scan_wechat_elements(collection_dir: str) -> list[int]:
    elements_dir = os.path.join(collection_dir, "elements")
    numbers: list[int] = []
    for directory, _, files in os.walk(elements_dir):
        for name in files:
            if not ELEMENT_FILE_RE.match(name):
                continue
            path = os.path.join(directory, name)
            try:
                text = open(path, encoding="utf-8", errors="replace").read()
            except OSError:
                continue
            has_wechat_remote = False
            for tag in IMG_TAG_RE.findall(text):
                url = pick_image_url(tag)
                if url and ("mmbiz" in url or "qpic" in url or "mp.weixin.qq.com/mp/qrcode" in url):
                    has_wechat_remote = True
                    break
            if has_wechat_remote:
                numbers.append(element_number(path))
    return sorted(numbers)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("collection", help="collection directory, e.g. systems/FreeLearning")
    parser.add_argument("elements", nargs="*", type=int, help="element numbers to fix")
    parser.add_argument("--all-wechat", action="store_true", help="scan and fix every element with remote WeChat images")
    parser.add_argument("--workers", type=int, default=6, help="parallel downloads")
    arguments = parser.parse_args()
    collection_dir = os.path.abspath(arguments.collection)
    numbers = list(arguments.elements)
    if arguments.all_wechat or not numbers:
        numbers = scan_wechat_elements(collection_dir)
        print(f"found {len(numbers)} elements with remote WeChat images")
    if not numbers:
        return 0
    return fix_elements(collection_dir, numbers, arguments.workers)


if __name__ == "__main__":
    sys.exit(main())
