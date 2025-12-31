// ==UserScript==
// @name         Gemini Chat History Walker (use conversation divs)
// @namespace    https://yudong-gemini-walker
// @version      1.2.0
// @description  遍历“近期对话”下的聊天条目（通过 data-test-id="conversation" 的 div），排除 Gem 区，点击每个聊天，关闭右侧面板，滚动到顶部并等待 1 秒。
// @match        https://gemini.google.com/*
// @run-at       document-idle
// @grant        GM_registerMenuCommand
// ==/UserScript==

(() => {
  'use strict';

  const LOG = (...args) => console.log('[GeminiWalker]', ...args);
  const sleep = (ms) => new Promise(res => setTimeout(res, ms));

  let running = false;
  let stopRequested = false;

  // 判断元素是否可见
  function isVisible(el) {
    if (!el) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // 根据文本精确找到某个标题元素（如“近期对话”）
  function findHeadingEl(text) {
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if ((node.nodeValue || '').trim() === text) {
        return node.parentElement;
      }
    }
    return null;
  }

  // 找到某个元素最近的可滚动容器
  function closestScrollable(el) {
    let cur = el;
    while (cur && cur !== document.documentElement) {
      const st = getComputedStyle(cur);
      const oy = st.overflowY;
      if ((oy === 'auto' || oy === 'scroll') && cur.scrollHeight > cur.clientHeight + 10) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  // 等待直到回调返回非空值
  async function waitFor(fn, timeoutMs = 15000, intervalMs = 200) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs && !stopRequested) {
      try {
        const v = fn();
        if (v) return v;
      } catch {}
      await sleep(intervalMs);
    }
    return null;
  }

  // 收集侧边栏中所有聊天项 div（排除 Gem 区）
  function collectConversationDivs() {
    // 找到“近期对话”或“固定的对话”标题作为锚点
    const recent = findHeadingEl('近期对话');
    const pinned = findHeadingEl('固定的对话');
    const anchor = recent || pinned;

    // 确定一个范围容器：nav 或 aside
    const scope = anchor
      ? anchor.closest('nav') || anchor.closest('aside') || document
      : document;

    // 获取所有聊天条目
    const allItems = Array.from(scope.querySelectorAll('div[role="button"][data-test-id="conversation"]'))
      .filter(isVisible);

    // 如果有“近期对话”的锚，则只取其下方的项
    let filtered = allItems;
    if (anchor) {
      const y0 = anchor.getBoundingClientRect().top - 5;
      filtered = allItems.filter(item => item.getBoundingClientRect().top >= y0);
    }

    // 去重：使用文本 + 大致位置
    const seen = new Set();
    const result = [];
    for (const item of filtered) {
      const title = (item.textContent || '').trim().slice(0, 120);
      const key = title + '@' + Math.round(item.getBoundingClientRect().top);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ item, title });
    }
    return result;
  }

  // 关闭右侧可能弹出的面板（按钮 aria-label="关闭面板"）
  async function closeRightPanelIfNeeded() {
    const btn = document.querySelector('button[aria-label="关闭面板"]');
    if (btn && isVisible(btn)) {
      btn.click();
      await sleep(300);
    }
  }

  // 将聊天内容滚动到顶部，并等待 1 秒
  async function scrollChatToTopAndWait() {
    // 全局滚到顶
    window.scrollTo(0, 0);

    // 滚动内部较大的可滚动容器
    const containers = Array.from(document.querySelectorAll('main, [role="main"], div'))
      .filter(isVisible)
      .filter(el => {
        try { return el.scrollHeight > el.clientHeight + 50; } catch { return false; }
      })
      .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))
      .slice(0, 2);

    for (const c of containers) {
      try { c.scrollTop = 0; } catch {}
    }

    await sleep(1000);
  }

  // 点击一个聊天条目，等待内容加载，关闭面板并回顶
  async function openConversation(itemDiv, title) {
    // 滚到视口内
    try { itemDiv.scrollIntoView({ block: 'center' }); } catch {}

    // 点击
    itemDiv.click();

    // 等待 URL 变化到 /app/<id>
    await waitFor(() => /^\/app\//.test(location.pathname), 12000, 200);
    await sleep(500);

    // 关面板并滚到顶
    await closeRightPanelIfNeeded();
    await scrollChatToTopAndWait();
  }

  async function run() {
    if (running) return;
    running = true;
    stopRequested = false;

    LOG('Start walking chat history…');
    // 找侧边栏锚点
    const anchor = await waitFor(() => findHeadingEl('近期对话') || findHeadingEl('固定的对话'), 12000, 250);
    if (!anchor) {
      LOG('找不到“近期对话”或“固定的对话”，请先展开左侧栏再运行。');
      running = false;
      return;
    }
    const sideScroll = closestScrollable(anchor);

    // 阶段 1：滚动侧栏加载所有对话
    const discovered = new Map();
    let stableCount = 0;
    while (!stopRequested) {
      const items = collectConversationDivs();
      items.forEach(({ item, title }) => {
        const key = title || Math.round(item.getBoundingClientRect().top).toString();
        if (!discovered.has(key)) discovered.set(key, { item, title });
      });

      const beforeSize = discovered.size;
      const prevTop = sideScroll.scrollTop;
      sideScroll.scrollTop = sideScroll.scrollHeight;
      await sleep(700);

      const afterSize = discovered.size;
      const moved = sideScroll.scrollTop !== prevTop;
      if (afterSize === beforeSize && !moved) {
        stableCount++;
      } else {
        stableCount = 0;
      }
      if (stableCount >= 3) break;
    }

    const allChats = Array.from(discovered.values());
    LOG(`发现 ${allChats.length} 条聊天记录。`);

    // 阶段 2：逐个打开
    for (let i = 0; i < allChats.length && !stopRequested; i++) {
      const { item, title } = allChats[i];
      LOG(`(${i + 1}/${allChats.length}) 打开：${title || '(无标题)'}`);
      await openConversation(item, title);
      // 返回到侧栏锚点附近，保证继续遍历
      try { anchor.scrollIntoView({ block: 'center' }); } catch {}
      await sleep(200);
    }

    LOG(stopRequested ? '已停止。' : '完成遍历。');
    running = false;
  }

  function stop() {
    stopRequested = true;
    LOG('收到停止指令');
  }

  // 在油猴菜单中注册启动/停止命令
  GM_registerMenuCommand('Start Gemini Walker', run);
  GM_registerMenuCommand('Stop Gemini Walker', stop);

  LOG('脚本已加载。请通过油猴菜单执行“Start Gemini Walker”开始遍历聊天。');
})();

