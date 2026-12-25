# SuperMemo Web Clipper

把网页文章整理成干净、可直接粘贴进 [SuperMemo](https://supermemo.guru/wiki/SuperMemo)（Windows 桌面版，兼容各版本）的 HTML，也可以配合 [SuperMemoAssistant 20 Community](https://github.com/sm18lr88/SMA) 的 Local API 直接创建为 SuperMemo 主题。附带的 Python 脚本用于把微信图床图片本地化。

微信文章复制到剪贴板时有两个坑，导致粘进 SuperMemo 后图片显示成红叉：

- 懒加载图片的 `<img>` 只有 `src="data:image/svg+xml,..."` 占位符，真实地址在 `data-src`；SuperMemo 的 [HTML 组件](https://help.supermemo.org/wiki/HTML_component) 用的是 IE/MSHTML 引擎，不跑微信的懒加载脚本，也不支持这种内联 SVG 占位。
- 微信图片挂在 `mmbiz.qpic.cn`，有防盗链/反爬，且部分链接带 `tp=webp`，会返回 IE 无法显示的 WebP。

## 文件

- `supermemo-web-clipper.user.js` — Tampermonkey 用户脚本：支持所有站点（微信公众号文章沿用专门处理），可复制到剪贴板或直接发送到 SuperMemo Local API
- `localize_images.py` — 配套 Python 脚本：把 [SuperMemo 集合](https://help.supermemo.org/wiki/Collection)里元素中的远端图片下载到本地并改写为 `[PrimaryStorage]` 路径

## supermemo-web-clipper.user.js

### 两种输出方式

- **发送到 SuperMemo**（右下角蓝色按钮，或 Tampermonkey 菜单命令「发送到 SuperMemo（Local API）」）
  - 通过 `GM_xmlhttpRequest`（`@connect localhost`）POST 到 `http://localhost:47321/api/v1/elements`，创建 `type: topic` 的主题：`title`、正文 `html`，以及 `references`（`title`/`author`/`source`/`date`/`link`），后者会成为 SuperMemo 原生参考字段。正文 HTML 以 `<h1>标题</h1>` 开头（若提取到的正文已含同一标题的 `<h1>` 则不重复），和复制模式一致。
  - 需要 SuperMemoAssistant 20 Community 正在运行并开启 Local API 插件（SMA 设置 → Local API → “Run the local API server”，默认端口 47321），以及在脚本菜单「设置 SuperMemo Local API 令牌」里填入 Token（SMA Local API 设置里点 Copy，或 `%UserProfile%\SuperMemoAssistant\Configs\SuperMemoAssistant.Plugins.LocalApi\LocalApiCfg.json` 的 `Token`）。地址可在同一菜单修改，默认 `http://localhost:47321`。
  - SuperMemo 可以在后台或托盘（Window : Hide SuperMemo）运行，无需在前台；请求不会切换当前显示的元素。
  - 不传 `parentId`，新元素挂在 Local API 设置的默认父元素下（默认是 SuperMemo 中当前显示的元素）。正文上限 2 MB，超过时会提示改用复制。
  - 图片地址按原样写入 HTML（远端地址不会自动下载），发送后在 SuperMemo 里按 `Ctrl+F8` 本地化，或运行 `localize_images.py`。
- **复制到 SuperMemo**（右下角绿色按钮，或菜单命令「复制到 SuperMemo（修正图片链接）」）
  - 把整理好的 HTML 通过 `GM_setClipboard(html, 'html')` 写入富文本剪贴板，并弹 toast 提示修正了多少张图。
  - 粘贴进 SuperMemo 后按 `Ctrl+F8` 本地化图片。

### 悬浮按钮显示/隐藏

右下角两个悬浮按钮可在 Tampermonkey 脚本菜单里开关（隐藏后仍可用菜单命令「发送到 SuperMemo」「复制到 SuperMemo」）：

- 「隐藏本网站悬浮按钮」/「显示本网站悬浮按钮」：只在当前网站隐藏，按域名保存在脚本存储里（适合不想看到按钮的站点）
- 「隐藏所有网站悬浮按钮」/「显示所有网站悬浮按钮」：全局开关

### 处理规则

- 匹配所有站点（`*://*/*`）；微信公众号文章（`mp.weixin.qq.com`）有专门处理：
  - 正文取 `#js_content`，标题 `#activity-name`，来源 `#js_name`，日期 `#publish_time`
  - `<img>` 的 `src` 取 `data-src`（微信懒加载真实地址），网址去掉 `#` 片段和 `tp=webp`（避免 CDN 返回 WebP）；无真实地址的占位图直接丢弃
  - 剥离 `script/style/svg/iframe/video`、广告/赞赏/二维码/工具栏（`.reward_area`、`.qr_code_pc`、`.rich_media_tool` 等）以及 `MP-/QQ-/WX-` 自定义元素
- 其他站点：
  - 在 `article`/`main`/`[role=main]`/`.post-content`/`.entry-content`/`.markdown-body` 等候选容器中按文本长度和块数量打分选正文（找不到时退回 `body`）
  - 标题取自 `og:title`/`h1`/`document.title`；来源取自 `og:site_name` 或域名；作者与日期取自 `author`/`article:published_time`/`<time datetime>` 等 meta
- 通用清洗（两种站点都适用）：
  - 只保留基础语义标签：`p br h1-h6 strong b em i u s sub sup ul ol li blockquote pre code hr a table thead tbody tr td th figcaption dl dt dd mark del ins caption`，块级 `div/section/figure/article/header/footer` 转为 `div`
  - 去掉站点样式与杂物：所有 `style`/`class`/`id`/字体标签/`script`/表单/导航/页脚/侧栏/广告/分享/评论等；属性只保留 `a[href]`、`td/th` 的 `colspan/rowspan`，以及图片的 `max-width:100%;height:auto`
  - 懒加载图片依次尝试 `data-src`/`data-original`/`data-lazy-src`/`data-actualsrc`/`src`，跳过 `data:` 占位；相对链接和图片地址转为绝对 URL
  - 复制输出格式：`<h1>标题</h1>` + `来源 · 日期 · 原文链接` 行 + `<hr>` + 正文

### 使用流程

1. 浏览器安装 Tampermonkey，导入 `supermemo-web-clipper.user.js`
2. （直接发送时）启动 SMA 并打开集合，开启 Local API 插件，复制 Token；在 Tampermonkey 脚本菜单运行「设置 SuperMemo Local API 令牌」填入 Token（地址默认 `http://localhost:47321`）
3. 打开文章 → 点右下角「发送到 SuperMemo」或「复制到 SuperMemo」，也可用 Tampermonkey 菜单命令
4. 若走复制：在 SuperMemo 按 `Ctrl+N`（Add a new article）粘贴。无论哪种方式，图片本地化可按 `Ctrl+F8`；如果 SM 自带的下载对某张图失败，再跑：
   ```bash
   python localize_images.py systems/FreeLearning <新元素号>
   ```

## localize_images.py（目前针对微信图床）

需要 Python 3 + Pillow（用于 WebP/BMP 转换）；运行时最好关闭 SuperMemo（或至少不要正在显示被改的元素）。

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
