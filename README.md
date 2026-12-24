# SuperMemo Web Clipper

> **本文所说的 SuperMemo 是 [SuperMemo for Windows](https://www.super-memory.com/)**（SuperMemo World 的桌面版间隔重复软件，当前版本 SuperMemo 20，文档见 [SuperMemo 20 Help](https://help.supermemo.org/wiki/SuperMemo_20_Help)），**不是** [supermemo.com](https://supermemo.com/) 上的在线 SuperMemo 应用。下文简称 SuperMemo。

把微信公众号文章整理成干净、可直接粘贴进 [SuperMemo for Windows](https://help.supermemo.org/wiki/HTML_component) 的 HTML，并附带一个用于把微信图床图片本地化的配套脚本。

微信文章复制到剪贴板时有两个坑，导致粘进 SuperMemo 后图片显示成红叉：

- 懒加载图片的 `<img>` 只有 `src="data:image/svg+xml,..."` 占位符，真实地址在 `data-src`；SuperMemo for Windows 的 [HTML 组件](https://help.supermemo.org/wiki/HTML_component) 用的是 IE/MSHTML 引擎，不跑微信的懒加载脚本，也不支持这种内联 SVG 占位。
- 微信图片挂在 `mmbiz.qpic.cn`，有防盗链/反爬，且部分链接带 `tp=webp`，会返回 IE 无法显示的 WebP。

## 文件

- `supermemo-web-clipper.user.js` — Tampermonkey 用户脚本（主工具；目前只处理微信文章页，后续可扩展其他站点）
- `localize_images.py` — 配套 Python 脚本：把 [SuperMemo for Windows 集合](https://help.supermemo.org/wiki/Collection)里已粘贴的元素中的远端图片下载到本地并改写为 `[PrimaryStorage]` 路径

## supermemo-web-clipper.user.js

已按你的选择改成只有模式 2：纯链接修正版，无 `GM_xmlhttpRequest` / Base64。

### 脚本做什么

- 只作用于 `https://mp.weixin.qq.com/s*` 文章页
- 触发方式：
  - 页面右下角悬浮按钮「复制到 SuperMemo」
  - Tampermonkey 扩展图标菜单命令「复制到 SuperMemo（修正图片链接）」
  - （用户脚本无法往浏览器原生右键菜单加项，这两个是 Tampermonkey 能做到的标准入口）
- 处理内容：
  - `<img>` 的 `src` 取 `data-src`（微信懒加载真实地址），无真实地址的占位图标直接丢弃
  - URL 去掉 `#` 片段、去掉 `tp=webp`（避免 CDN 返回 WebP，SuperMemo 的 IE 内核不显示 WebP）
  - 剥离 `script/style/svg/iframe/video/mp-common-*`、广告/赞赏/二维码/工具栏、所有微信 `class`/`style`/`data-*`
  - 输出干净简单的 HTML：`<h1>标题</h1>` + 公众号/日期/原文链接行 + 正文（p、strong、img、table、br 等基础标签）
  - 通过 `GM_setClipboard(html, 'html')` 写入富文本剪贴板，并弹 toast 提示修正了多少张图

### 使用流程

1. 浏览器安装 Tampermonkey，导入 `supermemo-web-clipper.user.js`
2. 打开微信文章 → 点右下角「复制到 SuperMemo」
3. 在 SuperMemo for Windows 按 `Ctrl+N`（Add a new article）粘贴
4. 对 HTML 组件按 `Ctrl+F8`（[Download images](https://help.supermemo.org/wiki/Component_menu#Download_images)）→ 本地化；如果 SM 自带的下载对某张图失败，再跑：
   ```bash
   python localize_images.py systems/FreeLearning <新元素号>
   ```
   （`localize_images.py` 现在只处理微信图床相关图片，两者互补）

## localize_images.py（目前针对微信图床）

需要 Python 3 + Pillow（用于 WebP/BMP 转换）；运行时最好关闭 SuperMemo for Windows（或至少不要正在显示被改的元素）。

```bash
# 修单个/多个元素
python localize_images.py systems/FreeLearning 4587

# 扫描整个集合，批量修复所有仍引用远端微信图片的元素
python localize_images.py systems/FreeLearning --all-wechat
```

行为：

- 对每个 `<img>`：优先取 `data-src`（懒加载真实地址），否则取 `src` 里的 http(s) 地址；去掉 `#` 片段
- 下载图片（无 Referer；若命中微信 140×140「未经授权」占位图则带 `https://mp.weixin.qq.com/` Referer 重试）
- 保存到 `<collection>/elements/wechat_images/<元素号>/<sha1 前 10 位>.<ext>`；WebP 转 JPEG/PNG，BMP 转 PNG，GIF 原样保留
- 改写 `<img>` 为 `src="file:///[PrimaryStorage]wechat_images/<元素号>/<hash>.<ext>" style="max-width:100%;height:auto"`
- 首次修改前备份为 `<元素>.HTM.wechatfix.bak`；下载失败的图片保留原标签并在结尾报告
- 支持并发下载（`--workers N`，默认 6）
