// ==UserScript==
// @name         SuperMemo Web Clipper
// @namespace    https://github.com/churchilldu/supermemo-web-clipper
// @version      2.1.1
// @description  把网页文章整理成干净的 HTML（去掉样式、字体、脚本等）复制到剪贴板，或通过 SuperMemo Assistant Local API 直接发送到 SuperMemo。支持任意网站；微信公众号文章沿用专门处理（修正懒加载图片、去掉 tp 参数、写入 Source/Date/Link 引用字段）。
// @match        *://*/*
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      localhost
// @connect      127.0.0.1
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const KEEP_TAGS = new Set([
    'P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'SUB', 'SUP',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE',
    'PRE', 'CODE', 'HR', 'A', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH',
    'FIGCAPTION', 'DL', 'DT', 'DD', 'MARK', 'DEL', 'INS', 'CAPTION',
  ]);
  const BLOCK_TAGS = new Set(['DIV', 'SECTION', 'FIGURE', 'ARTICLE', 'HEADER', 'FOOTER']);
  const WECHAT_DROP_SELECTOR = [
    'script', 'style', 'link', 'iframe', 'video', 'audio', 'noscript', 'svg', 'canvas',
    '.reward_area', '.qr_code_pc', '.rich_media_tool', '.original_area_primary', '.js_uneditable',
    '#sm-clipper-buttons', '#sm-copy-toast',
  ].join(',');
  const GENERIC_DROP_SELECTOR = [
    'script', 'style', 'link', 'iframe', 'frame', 'frameset', 'object', 'embed',
    'video', 'audio', 'noscript', 'svg', 'canvas', 'form', 'button', 'input', 'select', 'textarea',
    'nav', 'footer', 'aside', 'dialog',
    '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]', '[role="complementary"]', '[aria-hidden="true"]',
    '.advertisement', '.ads', '.ad', '.share', '.social-share', '.share-buttons',
    '.comments', '#comments', '.comment-list', '.related', '.related-posts', '.recommend',
    '.newsletter', '.subscribe', '.popup', '.modal', '.cookie', '.cookie-banner',
    '.breadcrumb', '.breadcrumbs', '.sidebar', '#sidebar',
    '#sm-clipper-buttons', '#sm-copy-toast',
  ].join(',');
  const IMG_STYLE = 'max-width:100%;height:auto';
  const API_TOKEN_KEY = 'smLocalApiToken';
  const API_BASE_KEY = 'smLocalApiBase';
  const BUTTONS_SHOWN_KEY = 'smButtonsShown';
  const HIDDEN_HOSTS_KEY = 'smHiddenHosts';
  const DEFAULT_API_BASE = 'http://localhost:47321';
  const API_MAX_BYTES = 2 * 1024 * 1024;
  const GENERIC_CANDIDATE_SELECTORS = [
    'article', 'main', '[role="main"]', '[role="article"]',
    '#content', '#main-content', '.post-content', '.article-content', '.entry-content',
    '.markdown-body', '.rich_media_content', '.post-body', '.story-body', '.article-body', '.article',
  ];

  function isWeChatSite() {
    return location.hostname === 'mp.weixin.qq.com';
  }

  function shortTitle(title) {
    return (title || '').slice(0, 30);
  }

  function normalizeWeChatImageUrl(image) {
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

  function genericImageUrl(image) {
    for (const attribute of ['data-src', 'data-original', 'data-lazy-src', 'data-actualsrc', 'src']) {
      let value = (image.getAttribute(attribute) || '').trim();
      if (!value || /^data:/i.test(value)) continue;
      if (value.startsWith('//')) value = 'https:' + value;
      try {
        return new URL(value, location.href).href;
      } catch (error) {
        continue;
      }
    }
    return null;
  }

  function cleanChildren(source, target, images, resolveImage) {
    for (const node of Array.from(source.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        target.appendChild(document.createTextNode(node.nodeValue));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName.toUpperCase();
      if (tag === 'IMG') {
        const url = resolveImage(node);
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
        cleanChildren(node, block, images, resolveImage);
        if (block.textContent.trim() || block.querySelector('img')) target.appendChild(block);
        continue;
      }
      if (KEEP_TAGS.has(tag)) {
        const copy = document.createElement(tag.toLowerCase());
        if (tag === 'A') {
          const href = (node.getAttribute('href') || '').trim();
          if (href) {
            try {
              const url = new URL(href, location.href);
              if (/^https?:$/i.test(url.protocol)) copy.setAttribute('href', url.href);
            } catch (error) {
              /* drop invalid links */
            }
          }
        }
        if (tag === 'TD' || tag === 'TH') {
          for (const attribute of ['colspan', 'rowspan']) {
            const value = node.getAttribute(attribute);
            if (value) copy.setAttribute(attribute, value);
          }
        }
        cleanChildren(node, copy, images, resolveImage);
        if (tag === 'P' && !copy.textContent.trim() && !copy.querySelector('img')) continue;
        target.appendChild(copy);
        continue;
      }
      cleanChildren(node, target, images, resolveImage);
    }
  }

  function cloneCleaned(root, dropSelector, resolveImage, stripWeChatElements) {
    const clone = root.cloneNode(true);
    clone.querySelectorAll(dropSelector).forEach((element) => element.remove());
    if (stripWeChatElements) {
      Array.from(clone.querySelectorAll('*')).forEach((element) => {
        if (/^(MP-|QQ-|WX-)/.test(element.tagName.toUpperCase())) element.remove();
      });
    }
    const content = document.createElement('div');
    const images = [];
    cleanChildren(clone, content, images, resolveImage);
    return { content, images };
  }

  function metaContent(names) {
    for (const name of names) {
      const element = document.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
      const value = element && (element.getAttribute('content') || '').trim();
      if (value) return value;
    }
    return '';
  }

  function firstNonEmpty(...values) {
    for (const value of values) {
      const text = (value || '').replace(/\s+/g, ' ').trim();
      if (text) return text;
    }
    return '';
  }

  function extractWeChatArticle() {
    const contentRoot = document.querySelector('#js_content');
    if (!contentRoot) return null;
    const title = ((document.querySelector('#activity-name') || {}).textContent || document.title || '')
      .replace(/\s+/g, ' ').trim();
    const account = ((document.querySelector('#js_name') || {}).textContent || '').trim();
    const date = ((document.querySelector('#publish_time') || {}).textContent || '').trim();
    const { content, images } = cloneCleaned(contentRoot, WECHAT_DROP_SELECTOR, normalizeWeChatImageUrl, true);
    return { title, source: account, author: '', date, link: location.href.split('#')[0], content, images };
  }

  function pickGenericRoot() {
    const seen = new Set();
    let best = null;
    let bestScore = 0;
    for (const selector of GENERIC_CANDIDATE_SELECTORS) {
      for (const element of document.querySelectorAll(selector)) {
        if (seen.has(element)) continue;
        seen.add(element);
        const textLength = ((element.innerText || '').trim()).length;
        if (textLength < 40) continue;
        const blocks = element.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, pre').length;
        const score = textLength + blocks * 40;
        if (score > bestScore) {
          best = element;
          bestScore = score;
        }
      }
    }
    return best || document.body;
  }

  function extractGenericArticle() {
    const root = pickGenericRoot();
    const title = firstNonEmpty(
      metaContent(['og:title', 'twitter:title']),
      document.querySelector('h1') && document.querySelector('h1').textContent,
      document.title,
    );
    const siteName = firstNonEmpty(metaContent(['og:site_name']), location.hostname.replace(/^www\./i, ''));
    const author = firstNonEmpty(metaContent(['author', 'article:author', 'og:article:author']));
    let date = firstNonEmpty(metaContent([
      'article:published_time', 'og:article:published_time', 'datePublished', 'date', 'pubdate', 'publishdate', 'DC.date.issued',
    ]));
    if (!date) {
      const timeElement = root.querySelector('time[datetime]') || document.querySelector('time[datetime]');
      if (timeElement) date = (timeElement.getAttribute('datetime') || timeElement.textContent || '').trim();
    }
    const { content, images } = cloneCleaned(root, GENERIC_DROP_SELECTOR, genericImageUrl, false);
    return { title, source: siteName, author, date, link: location.href.split('#')[0], content, images };
  }

  function buildArticle() {
    if (isWeChatSite()) {
      const article = extractWeChatArticle();
      if (!article) return { error: '找不到文章正文（#js_content）——页面可能未加载完或不是文章页' };
      if (!article.content.textContent.trim() && !article.content.querySelector('img')) {
        return { error: '文章正文为空——页面可能未加载完' };
      }
      return { article };
    }
    const article = extractGenericArticle();
    if (!article.content.textContent.trim() && !article.content.querySelector('img')) {
      return { error: '未能在本页识别出正文内容' };
    }
    return { article };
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

  function buildReferences(article) {
    const references = {};
    if (article.title) references.title = article.title;
    if (article.author) references.author = article.author;
    if (article.source) references.source = article.source;
    if (article.date) references.date = article.date;
    if (/^https?:\/\//i.test(article.link || '')) references.link = article.link;
    return Object.keys(references).length ? references : null;
  }

  function buildClipboardHtml(article) {
    const wrapper = document.createElement('div');
    const heading = document.createElement('h1');
    heading.textContent = article.title;
    wrapper.appendChild(heading);

    const meta = document.createElement('p');
    const metaPrefix = [article.source, article.date].filter(Boolean).join(' · ');
    meta.appendChild(document.createTextNode(metaPrefix ? metaPrefix + ' · ' : ''));
    if (/^https?:\/\//i.test(article.link || '')) {
      const link = document.createElement('a');
      link.setAttribute('href', article.link);
      link.textContent = article.link;
      meta.appendChild(link);
    }
    if (meta.textContent.trim()) wrapper.appendChild(meta);

    wrapper.appendChild(document.createElement('hr'));
    wrapper.appendChild(article.content);
    return wrapper.innerHTML;
  }

  function copyArticle() {
    const built = buildArticle();
    if (built.error) {
      toast(built.error, true);
      return;
    }
    const { article } = built;
    const hint = isWeChatSite() ? '——粘贴后在 SuperMemo 按 Ctrl+F8 本地化图片' : '';
    try {
      GM_setClipboard(buildClipboardHtml(article), 'html');
    } catch (error) {
      toast('写入剪贴板失败：' + error.message, true);
      return;
    }
    toast(`已复制《${shortTitle(article.title)}》——已修正 ${article.images.length} 张图片链接${hint}`, false);
  }

  function buildTopicHtml(article) {
    const container = document.createElement('div');
    const normalize = (text) => (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const title = normalize(article.title);
    const existingHeading = article.content.querySelector('h1');
    const existingText = existingHeading ? normalize(existingHeading.textContent) : '';
    const titleAlreadyShown = title && existingText && (existingText.includes(title) || title.includes(existingText));
    if (article.title && !titleAlreadyShown) {
      const heading = document.createElement('h1');
      heading.textContent = article.title;
      container.appendChild(heading);
    }
    container.appendChild(article.content);
    return container.innerHTML;
  }

  function configureApi() {
    const currentToken = GM_getValue(API_TOKEN_KEY, '');
    const currentBase = GM_getValue(API_BASE_KEY, DEFAULT_API_BASE);
    const token = window.prompt('SuperMemo Local API 访问令牌（SMA → Local API 设置 → Copy）：', currentToken);
    if (token === null) return null;
    const base = window.prompt('Local API 地址：', currentBase);
    if (base === null) return null;
    const trimmedBase = base.trim().replace(/\/+$/, '') || DEFAULT_API_BASE;
    GM_setValue(API_TOKEN_KEY, token.trim());
    GM_setValue(API_BASE_KEY, trimmedBase);
    toast('已保存 SuperMemo Local API 设置', false);
    return { token: token.trim(), base: trimmedBase };
  }

  function apiSettings() {
    const token = GM_getValue(API_TOKEN_KEY, '');
    const base = (GM_getValue(API_BASE_KEY, DEFAULT_API_BASE) || DEFAULT_API_BASE).replace(/\/+$/, '');
    if (!token) return configureApi();
    return { token, base };
  }

  function sendArticle() {
    const built = buildArticle();
    if (built.error) {
      toast(built.error, true);
      return;
    }
    const { article } = built;
    const settings = apiSettings();
    if (!settings) return;
    if (!settings.token) {
      toast('未设置 SuperMemo Local API 访问令牌', true);
      return;
    }

    const payload = { type: 'topic', html: buildTopicHtml(article) };
    if (article.title) payload.title = article.title;
    const references = buildReferences(article);
    if (references) payload.references = references;
    const body = JSON.stringify(payload);
    if (new Blob([body]).size > API_MAX_BYTES) {
      toast('内容超过 Local API 的 2 MB 上限，请改用“复制到 SuperMemo”', true);
      return;
    }

    toast('正在发送到 SuperMemo…', false);
    GM_xmlhttpRequest({
      method: 'POST',
      url: settings.base + '/api/v1/elements',
      headers: {
        'Authorization': 'Bearer ' + settings.token,
        'Content-Type': 'application/json',
      },
      data: body,
      timeout: 20000,
      onload: (response) => {
        let json = null;
        try {
          json = JSON.parse(response.responseText);
        } catch (error) {
          /* not JSON */
        }
        if (response.status === 201 && json && json.id) {
          toast(`已发送到 SuperMemo（元素 #${json.id}）`, false);
        } else {
          const message = json && json.error ? json.error : 'HTTP ' + response.status;
          toast('发送到 SuperMemo 失败：' + message, true);
        }
      },
      onerror: () => toast('无法连接 SuperMemo Local API——确认 SMA 正在运行并已开启 Local API', true),
      ontimeout: () => toast('发送超时——SuperMemo 可能正忙（请关闭其对话框）', true),
    });
  }

  function hiddenHosts() {
    try {
      const parsed = JSON.parse(GM_getValue(HIDDEN_HOSTS_KEY, '[]'));
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      return [];
    }
  }

  function saveHiddenHosts(hosts) {
    GM_setValue(HIDDEN_HOSTS_KEY, JSON.stringify(hosts));
  }

  function buttonsGloballyShown() {
    return GM_getValue(BUTTONS_SHOWN_KEY, true) !== false;
  }

  function buttonsVisible() {
    return buttonsGloballyShown() && !hiddenHosts().includes(location.hostname);
  }

  function toggleButtonsForThisSite() {
    const hosts = hiddenHosts();
    const host = location.hostname;
    const index = hosts.indexOf(host);
    if (index >= 0) hosts.splice(index, 1);
    else hosts.push(host);
    saveHiddenHosts(hosts);
    syncFloatingButtons();
    const hostHidden = hosts.includes(host);
    const globalNote = buttonsGloballyShown() ? '' : '（当前已在所有网站隐藏悬浮按钮）';
    toast((hostHidden ? '已在本网站隐藏悬浮按钮' : '已在本网站显示悬浮按钮') + globalNote, false);
    registerMenuCommands(true);
  }

  function toggleButtonsGlobally() {
    const shown = !buttonsGloballyShown();
    GM_setValue(BUTTONS_SHOWN_KEY, shown);
    syncFloatingButtons();
    toast(shown ? '已在所有网站显示悬浮按钮' : '已在所有网站隐藏悬浮按钮', false);
    registerMenuCommands(true);
  }

  function syncFloatingButtons() {
    if (buttonsVisible()) addFloatingButtons();
    else removeFloatingButtons();
  }

  let menuRegistered = false;
  const menuCommandIds = [];

  function registerMenuCommands(labelsChanged = false) {
    const canUnregister = typeof GM_unregisterMenuCommand === 'function';
    if (menuRegistered && (labelsChanged === false || canUnregister === false)) return;
    if (canUnregister) {
      for (const id of menuCommandIds) {
        try {
          GM_unregisterMenuCommand(id);
        } catch (error) {
          /* ignore */
        }
      }
      menuCommandIds.length = 0;
    }
    const register = (label, callback) => {
      const id = GM_registerMenuCommand(label, callback);
      if (id !== undefined) menuCommandIds.push(id);
    };
    register('发送到 SuperMemo（Local API）', sendArticle);
    register('复制到 SuperMemo（修正图片链接）', copyArticle);
    register(
      hiddenHosts().includes(location.hostname) ? '显示本网站悬浮按钮' : '隐藏本网站悬浮按钮',
      toggleButtonsForThisSite,
    );
    register(buttonsGloballyShown() ? '隐藏所有网站悬浮按钮' : '显示所有网站悬浮按钮', toggleButtonsGlobally);
    register('设置 SuperMemo Local API 令牌', configureApi);
    menuRegistered = true;
  }

  function removeFloatingButtons() {
    const existing = document.getElementById('sm-clipper-buttons');
    if (existing) existing.remove();
  }

  function addFloatingButtons() {
    if (document.getElementById('sm-clipper-buttons')) return;
    const container = document.createElement('div');
    container.id = 'sm-clipper-buttons';
    container.style.cssText = [
      'position:fixed', 'right:20px', 'bottom:120px', 'z-index:2147483646',
      'display:flex', 'flex-direction:column', 'gap:8px', 'align-items:flex-end',
    ].join(';');

    const makeButton = (id, label, title, background, onClick) => {
      const button = document.createElement('button');
      button.id = id;
      button.type = 'button';
      button.textContent = label;
      button.title = title;
      button.style.cssText = [
        'padding:8px 12px', 'border:0', 'border-radius:6px', 'cursor:pointer',
        'background:' + background, 'color:#fff', 'box-shadow:0 2px 8px rgba(0,0,0,.2)',
        'font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
        'white-space:nowrap',
      ].join(';');
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      });
      return button;
    };

    container.appendChild(makeButton(
      'sm-send-button', '发送到 SuperMemo',
      '去掉样式字体后通过 SMA Local API 直接创建 SuperMemo 主题',
      '#2563eb', sendArticle,
    ));
    container.appendChild(makeButton(
      'sm-copy-button', '复制到 SuperMemo',
      '整理成干净的 HTML 复制到剪贴板；粘贴进 SuperMemo 后按 Ctrl+F8 本地化图片',
      '#07c160', copyArticle,
    ));
    document.body.appendChild(container);
  }

  syncFloatingButtons();
  registerMenuCommands();
})();
