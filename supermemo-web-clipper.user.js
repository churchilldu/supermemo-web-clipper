// ==UserScript==
// @name         SuperMemo Web Clipper
// @namespace    https://github.com/churchilldu/supermemo-web-clipper
// @version      1.1.0
// @description  把网页文章整理成干净的 HTML 复制到剪贴板：修正懒加载图片（data-src → src）、去掉 tp=webp 等参数、剥离站点样式与脚本，并写入 SuperMemo 风格的参考字段标记（Source/Date/Link，目前支持微信公众号）。粘贴进 SuperMemo 后可用 Ctrl+F8 本地化，或运行 localize_images.py。
// @match        https://mp.weixin.qq.com/s*
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const KEEP_TAGS = new Set([
    'P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'SUB', 'SUP',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE',
    'PRE', 'CODE', 'HR', 'A', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'FIGCAPTION',
  ]);
  const BLOCK_TAGS = new Set(['DIV', 'SECTION', 'FIGURE', 'ARTICLE', 'HEADER', 'FOOTER']);
  const DROP_SELECTOR = [
    'script', 'style', 'link', 'iframe', 'video', 'audio', 'noscript', 'svg', 'canvas',
    '.reward_area', '.qr_code_pc', '.rich_media_tool', '.original_area_primary', '.js_uneditable',
  ].join(',');
  const IMG_STYLE = 'max-width:100%;height:auto';

  function normalizeImageUrl(image) {
    for (const attribute of ['data-src', 'src']) {
      let value = (image.getAttribute(attribute) || '').trim();
      if (!value) continue;
      if (value.startsWith('//')) value = 'https:' + value;
      if (!/^https?:\/\//i.test(value)) continue;
      value = value.split('#')[0];
      try {
        const url = new URL(value);
        url.searchParams.delete('tp');
        return url.href;
      } catch (error) {
        return value;
      }
    }
    return null;
  }

  function cleanChildren(source, target, images) {
    for (const node of Array.from(source.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        target.appendChild(document.createTextNode(node.nodeValue));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName.toUpperCase();
      if (tag === 'IMG') {
        const url = normalizeImageUrl(node);
        if (!url) continue;
        const image = document.createElement('img');
        image.setAttribute('src', url);
        image.setAttribute('style', IMG_STYLE);
        images.push(url);
        target.appendChild(image);
        continue;
      }
      if (BLOCK_TAGS.has(tag)) {
        const block = document.createElement('div');
        cleanChildren(node, block, images);
        if (block.textContent.trim() || block.querySelector('img')) target.appendChild(block);
        continue;
      }
      if (KEEP_TAGS.has(tag)) {
        const copy = document.createElement(tag.toLowerCase());
        if (tag === 'A') {
          const href = node.getAttribute('href') || '';
          if (/^https?:\/\//i.test(href)) copy.setAttribute('href', href);
        }
        if (tag === 'TD' || tag === 'TH') {
          for (const attribute of ['colspan', 'rowspan']) {
            const value = node.getAttribute(attribute);
            if (value) copy.setAttribute(attribute, value);
          }
        }
        cleanChildren(node, copy, images);
        if (tag === 'P' && !copy.textContent.trim() && !copy.querySelector('img')) continue;
        target.appendChild(copy);
        continue;
      }
      cleanChildren(node, target, images);
    }
  }

  let toastTimer = null;
  function toast(message, isError) {
    let box = document.getElementById('sm-copy-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'sm-copy-toast';
      box.style.cssText = [
        'position:fixed', 'left:50%', 'bottom:96px', 'transform:translateX(-50%)',
        'z-index:2147483647', 'padding:10px 16px', 'border-radius:6px',
        'font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
        'color:#fff', 'box-shadow:0 4px 16px rgba(0,0,0,.25)', 'max-width:70vw', 'text-align:center',
      ].join(';');
      document.body.appendChild(box);
    }
    box.textContent = message;
    box.style.background = isError ? '#c0392b' : '#2c7a4b';
    box.style.display = 'block';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.style.display = 'none'; }, 3500);
  }

  function copyArticle() {
    const contentRoot = document.querySelector('#js_content');
    if (!contentRoot) {
      toast('找不到文章正文（#js_content）——页面可能未加载完或不是文章页', true);
      return;
    }
    const title = ((document.querySelector('#activity-name') || {}).textContent || document.title || '')
      .replace(/\s+/g, ' ').trim();
    const account = ((document.querySelector('#js_name') || {}).textContent || '').trim();
    const date = ((document.querySelector('#publish_time') || {}).textContent || '').trim();
    const sourceUrl = location.href.split('#')[0];

    const clone = contentRoot.cloneNode(true);
    clone.querySelectorAll(DROP_SELECTOR).forEach((element) => element.remove());
    Array.from(clone.querySelectorAll('*')).forEach((element) => {
      if (/^(MP-|QQ-|WX-)/.test(element.tagName.toUpperCase())) element.remove();
    });

    const content = document.createElement('div');
    const images = [];
    cleanChildren(clone, content, images);

    const wrapper = document.createElement('div');
    const heading = document.createElement('h1');
    heading.textContent = title;
    wrapper.appendChild(heading);

    // SuperMemo reference field markup: <span class=headers>Label:</span> <span class=RefText> value</span>
    const referenceField = (label, contentNode) => {
      const field = document.createElement('span');
      const headers = document.createElement('span');
      headers.className = 'headers';
      headers.textContent = label + ':';
      const refText = document.createElement('span');
      refText.className = 'RefText';
      refText.appendChild(document.createTextNode(' '));
      refText.appendChild(contentNode);
      field.appendChild(headers);
      field.appendChild(refText);
      return field;
    };
    const meta = document.createElement('p');
    const appendField = (label, contentNode) => {
      if (meta.childNodes.length) meta.appendChild(document.createTextNode(' '));
      meta.appendChild(referenceField(label, contentNode));
    };
    if (account) appendField('Source', document.createTextNode(account));
    if (date) appendField('Date', document.createTextNode(date));
    const link = document.createElement('a');
    link.setAttribute('href', sourceUrl);
    link.textContent = sourceUrl;
    appendField('Link', link);
    if (meta.childNodes.length) wrapper.appendChild(meta);

    wrapper.appendChild(document.createElement('hr'));
    wrapper.appendChild(content);

    try {
      GM_setClipboard(wrapper.innerHTML, 'html');
    } catch (error) {
      toast('写入剪贴板失败：' + error.message, true);
      return;
    }
    toast(`已复制《${title.slice(0, 30)}》——已修正 ${images.length} 张图片链接（粘贴后在 SuperMemo 按 Ctrl+F8 本地化）`, false);
  }

  GM_registerMenuCommand('复制到 SuperMemo（修正图片链接）', copyArticle);

  function addFloatingButton() {
    const button = document.createElement('button');
    button.id = 'sm-copy-button';
    button.type = 'button';
    button.textContent = '复制到 SuperMemo';
    button.title = '修正 data-src 懒加载图片和样式后复制 HTML；粘贴进 SuperMemo 后按 Ctrl+F8 本地化图片';
    button.style.cssText = [
      'position:fixed', 'right:20px', 'bottom:120px', 'z-index:2147483646',
      'padding:8px 12px', 'border:0', 'border-radius:6px', 'cursor:pointer',
      'background:#07c160', 'color:#fff', 'box-shadow:0 2px 8px rgba(0,0,0,.2)',
      'font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
      'white-space:nowrap',
    ].join(';');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      copyArticle();
    });
    document.body.appendChild(button);
  }

  addFloatingButton();
})();
