import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname} from 'node:path';
import {
  DEFAULT_META_LAYOUT_PREFS,
  normalizeMetaLayoutPrefs,
} from '../src/chat-desktop-bridge.ts';

export function readMetaLayoutPrefs(prefsFile) {
  if (!prefsFile || !existsSync(prefsFile)) return {...DEFAULT_META_LAYOUT_PREFS};
  try {
    const parsed = JSON.parse(readFileSync(prefsFile, 'utf8'));
    return normalizeMetaLayoutPrefs(parsed?.metaLayout);
  } catch {
    return {...DEFAULT_META_LAYOUT_PREFS};
  }
}

export function writeMetaLayoutPrefs(prefsFile, prefs) {
  const normalized = normalizeMetaLayoutPrefs(prefs);
  if (!prefsFile) return normalized;
  let existing = {};
  if (existsSync(prefsFile)) {
    try {
      const parsed = JSON.parse(readFileSync(prefsFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
    } catch {
      existing = {};
    }
  }
  mkdirSync(dirname(prefsFile), {recursive: true});
  const payload = JSON.stringify({...existing, metaLayout: normalized});
  const tempFile = prefsFile + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tempFile, payload, {flag: 'wx'});
    renameSync(tempFile, prefsFile);
  } catch {
    try { rmSync(tempFile, {force: true}); } catch {}
    writeFileSync(prefsFile, payload);
  }
  return normalized;
}

// ============================================================================
// Page-injected Meta Business Suite layout helpers (serialized via runMeta).
// Must stay completely self-contained: no module-scope variable closures and no raw HTML string injection.
// ============================================================================

export function clampMetaListWidthInPage(rawWidth, containerWidth) {
  if (typeof rawWidth !== 'number' || !Number.isFinite(rawWidth)) return null;
  const MIN_WIDTH = 200;
  const MAX_WIDTH = 460;
  const CHAT_FLOOR = 280;
  const NARROW_FLOOR = 120;
  const rounded = Math.round(rawWidth);
  if (typeof containerWidth === 'number' && Number.isFinite(containerWidth) && containerWidth > 0) {
    const maxAllowed = Math.min(MAX_WIDTH, Math.floor(containerWidth - CHAT_FLOOR));
    if (maxAllowed < NARROW_FLOOR) return null;
    const minAllowed = Math.min(MIN_WIDTH, maxAllowed);
    return Math.min(maxAllowed, Math.max(minAllowed, rounded));
  }
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, rounded));
}

export function isMetaInboxPage(doc = document, loc = location) {
  if (!doc || !loc) return false;
  if (loc.hostname !== 'business.facebook.com') return false;
  const pathname = String(loc.pathname || '');
  if (/^\/(?:business\/login|login|logout|checkpoint|two_step_verification|recover(?:\/|$)|security(?:\/|$))/i.test(pathname)) {
    return false;
  }
  if (doc.querySelector?.('input[type="password"], form[action*="login"], #login_form')) return false;
  if (/^\/(?:latest\/)?inbox(?:\/|$)/i.test(pathname)) return true;
  return Boolean(doc.querySelector?.('[data-pagelet="BizInboxDetailSectionWrapper"], [data-pagelet="BizInboxDetailViewHeaderSectionWrapper"]'));
}

export function scoreMetaRightSidebar(el) {
  if (!el || el.nodeType !== 1) return 0;
  if (el.getAttribute?.('data-vela-meta-resizer') === '1') return 0;
  if (el.querySelector?.('[data-pagelet="BizInboxDetailSectionWrapper"], [data-pagelet="BizInboxDetailViewHeaderSectionWrapper"], [data-tk-floating-bar], [data-tk-outbox]')) {
    return 0;
  }
  const boxes = el.querySelectorAll ? Array.from(el.querySelectorAll('[role="textbox"]')) : [];
  if (boxes.some(box => box.__lexicalEditor)) return 0;

  let score = 0;
  const pagelet = String(el.getAttribute?.('data-pagelet') || '');
  const innerPagelet = el.querySelector?.('[data-pagelet*="Context" i], [data-pagelet*="Profile" i], [data-pagelet*="Sidebar" i], [data-pagelet*="Contact" i]');
  if (/BizInbox.*(?:Context|Profile|Sidebar|Detail.*Info|Contact)/i.test(pagelet) || innerPagelet) {
    score += 2;
  }

  const aria = String(el.getAttribute?.('aria-label') || '').trim();
  if (/^(?:关于|个人主页|联系人详情|用户信息|客户资料|About|Profile|Contact details|User info|Customer details)$/i.test(aria)) {
    score += 2;
  }

  const collectText = root => {
    const parts = [];
    let chars = 0;
    let walked = 0;
    const stack = [root];
    while (stack.length && walked < 400 && chars < 6000) {
      const node = stack.pop();
      if (!node) continue;
      walked += 1;
      if (node.nodeType === 3) {
        const piece = String(node.textContent || '').trim();
        if (piece) {
          parts.push(piece);
          chars += piece.length + 1;
        }
        continue;
      }
      const children = node.childNodes?.length ? node.childNodes : node.children;
      if (children && children.length) {
        for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
      } else {
        const piece = String(node.textContent || '').trim();
        if (piece) {
          parts.push(piece);
          chars += piece.length + 1;
        }
      }
    }
    return parts.length ? parts.join(' ') : String(root.textContent || '').slice(0, 6000);
  };

  const text = collectText(el);
  const groups = [
    /(?:关于|查看个人主页|Facebook\s*个人主页|Instagram\s*个人主页|主页资料|\bAbout\b|\bView profile\b|\bFacebook profile\b|\bInstagram profile\b|\bProfile details\b)/i,
    /(?:成效|活动|动态|订单|互动|\bActivity\b|\bOrders\b|\bPerformance\b|\bEngagement\b)/i,
    /(?:数据分享|潜客阶段|潜在客户|销售线索|添加备注|备注|客户信息|\bData sharing\b|\bLead stage\b|\bLead status\b|\bAdd note\b|\bNotes\b|\bCustomer info\b)/i,
    /(?:添加标签|标签|\bAdd label\b|\bLabels\b|\bTags\b)/i,
  ];
  let matchedGroups = 0;
  for (const pattern of groups) {
    if (pattern.test(text)) matchedGroups += 1;
  }
  score += matchedGroups;
  return matchedGroups >= 2 || (score >= 3 && matchedGroups >= 1) ? score : 0;
}

export function scoreMetaConversationList(el) {
  if (!el || el.nodeType !== 1) return 0;
  if (el.getAttribute?.('data-vela-meta-resizer') === '1') return 0;
  if (el.querySelector?.('[data-pagelet="BizInboxDetailSectionWrapper"], [data-pagelet="BizInboxDetailViewHeaderSectionWrapper"], [data-tk-floating-bar], [data-tk-outbox]')) {
    return 0;
  }
  const boxes = el.querySelectorAll ? Array.from(el.querySelectorAll('[role="textbox"]')) : [];
  if (boxes.some(box => box.__lexicalEditor)) return 0;

  let score = 0;
  const pagelet = String(el.getAttribute?.('data-pagelet') || '');
  const innerListPagelet = el.querySelector?.('[data-pagelet*="ThreadList" i], [data-pagelet*="InboxList" i], [data-pagelet*="ConversationList" i]');
  if (/(?:ThreadList|InboxList|ConversationList)/i.test(pagelet) || innerListPagelet) {
    score += 3;
  }

  const aria = String(el.getAttribute?.('aria-label') || '').trim();
  if (/(?:对话|会话|收件箱|消息列表|Chats|Conversations|Inbox|Threads)/i.test(aria)) {
    score += 2;
  }

  const hasSearch = Boolean(el.querySelector?.(
    'input[type="search"], [role="searchbox"], input[placeholder*="搜索"], input[placeholder*="Search" i], input[aria-label*="搜索"], input[aria-label*="Search" i]',
  ));
  if (hasSearch) score += 2;

  const hasListContainer = Boolean(el.querySelector?.('[role="list"], [role="listbox"], [role="grid"], [role="tree"]'));
  if (hasListContainer) score += 1;

  const rowCount = el.querySelectorAll ? el.querySelectorAll('[role="listitem"], [role="row"], [role="option"], [role="tab"]').length : 0;
  if (rowCount >= 2) score += 2;

  return score >= 2 ? score : 0;
}

export function findMetaLayoutTargets(doc = document, win = window) {
  const empty = {splitRow: null, listCol: null, chatCol: null, rightSidebar: null};
  if (!doc || !win) return empty;

  const rectOf = node => {
    try {
      const r = node?.getBoundingClientRect?.();
      if (!r || !Number.isFinite(r.width) || !Number.isFinite(r.height)) return null;
      return r;
    } catch {
      return null;
    }
  };

  const isHiddenByStyle = node => {
    if (!node || node.hidden || node.getAttribute?.('aria-hidden') === 'true') return true;
    try {
      const css = win.getComputedStyle?.(node);
      return Boolean(css && (css.display === 'none' || css.visibility === 'hidden'));
    } catch {
      return false;
    }
  };

  const findChatAnchor = () => {
    const boxes = doc.querySelectorAll ? Array.from(doc.querySelectorAll('[role="textbox"]')) : [];
    const lexical = boxes.find(box => box.__lexicalEditor);
    if (lexical) return lexical;
    const header = doc.querySelector?.('[data-pagelet="BizInboxDetailViewHeaderSectionWrapper"]');
    if (header) return header;
    const detail = doc.querySelector?.('[data-pagelet="BizInboxDetailSectionWrapper"]');
    if (detail) return detail;
    return boxes.find(box => box.getAttribute?.('contenteditable') === 'true') || null;
  };

  const anchor = findChatAnchor();
  if (!anchor) return empty;

  let splitRow = null;
  let listCol = null;
  let chatCol = null;
  let rightSidebar = null;

  let pane = anchor;
  for (let depth = 0; depth < 14 && pane && pane !== doc.body && pane !== doc.documentElement; depth += 1) {
    const row = pane.parentElement;
    if (!row || row === doc.documentElement) break;
    const siblings = Array.from(row.children || []).filter(child =>
      child && child.nodeType === 1 && child.getAttribute?.('data-vela-meta-resizer') !== '1',
    );
    if (siblings.length >= 2) {
      const paneIndex = siblings.indexOf(pane);
      const paneRect = rectOf(pane);
      const rowRect = rectOf(row);

      if (paneIndex >= 0 && paneRect && rowRect && paneRect.height >= 200 && rowRect.width >= 420) {
        if (!rightSidebar) {
          let bestRight = null;
          let bestRightScore = 0;
          for (let i = paneIndex + 1; i < siblings.length; i += 1) {
            const sib = siblings[i];
            if (sib === pane) continue;
            const markedHidden = sib.getAttribute?.('data-vela-meta-hidden-right') === '1';
            if (!markedHidden) {
              if (isHiddenByStyle(sib)) continue;
              const sibRect = rectOf(sib);
              if (!sibRect || sibRect.width < 180 || sibRect.width > 480 || sibRect.height < 220) continue;
              if (sibRect.left < paneRect.right - 24) continue;
              if (sibRect.width >= rowRect.width * 0.55) continue;
            }
            const sc = scoreMetaRightSidebar(sib);
            if (sc > bestRightScore) {
              bestRightScore = sc;
              bestRight = sib;
            }
          }
          if (bestRight) rightSidebar = bestRight;
        }

        if (!listCol && paneRect.width >= 200) {
          let bestLeft = null;
          let bestLeftScore = 0;
          let bestLeftEdge = -Infinity;
          for (let i = 0; i < paneIndex; i += 1) {
            const sib = siblings[i];
            if (sib === pane || sib === rightSidebar || isHiddenByStyle(sib)) continue;
            const sibRect = rectOf(sib);
            if (!sibRect || sibRect.width < 180 || sibRect.width > 520 || sibRect.height < 220) continue;
            if (sibRect.right > paneRect.left + 20 || sibRect.left >= paneRect.left) continue;
            const sc = scoreMetaConversationList(sib);
            if (sc > 0 && (sibRect.right > bestLeftEdge || (sibRect.right === bestLeftEdge && sc > bestLeftScore))) {
              bestLeftScore = sc;
              bestLeftEdge = sibRect.right;
              bestLeft = sib;
            }
          }
          if (bestLeft) {
            splitRow = row;
            listCol = bestLeft;
            chatCol = pane;
          }
        }
      }
    }
    if (listCol && rightSidebar) break;
    pane = row;
  }

  return {splitRow, listCol, chatCol, rightSidebar};
}

export function createMetaLayoutController({
  doc = document,
  win = window,
  loc = location,
  onCommitWidth,
} = {}) {
  const STYLE_ID = 'vela-meta-layout-style';
  const HIDDEN_ATTR = 'data-vela-meta-hidden-right';
  const LIST_ATTR = 'data-vela-meta-list-col';
  const RESIZER_ATTR = 'data-vela-meta-resizer';
  const RESIZING_ATTR = 'data-vela-meta-resizing';
  const LIST_VAR = '--vela-meta-list-width';
  const RESIZER_CSS = [
    `[${HIDDEN_ATTR}="1"]{display:none !important;}`,
    `[${LIST_ATTR}="1"]{width:var(${LIST_VAR}) !important;min-width:var(${LIST_VAR}) !important;max-width:var(${LIST_VAR}) !important;flex-basis:var(${LIST_VAR}) !important;flex-grow:0 !important;flex-shrink:0 !important;box-sizing:border-box !important;}`,
    `[${LIST_ATTR}="1"] > *{max-width:100% !important;min-width:0 !important;}`,
    `html[${RESIZING_ATTR}="1"],html[${RESIZING_ATTR}="1"] *{user-select:none !important;cursor:col-resize !important;}`,
    `[${RESIZER_ATTR}="1"]{position:fixed;z-index:50;width:6px;margin:0;padding:0;border:0;background:transparent;cursor:col-resize;touch-action:none;display:flex;align-items:stretch;justify-content:center;}`,
    `[${RESIZER_ATTR}="1"] > .vela-meta-resizer-line{width:2px;height:100%;background:transparent;transition:background-color 120ms ease;pointer-events:none;}`,
    `[${RESIZER_ATTR}="1"]:hover > .vela-meta-resizer-line{background:rgba(59,130,246,0.55);}`,
    `[${RESIZER_ATTR}="1"][data-dragging="1"] > .vela-meta-resizer-line{background:rgba(37,99,235,0.88);}`,
  ].join('\n');

  let prefs = {hideRightSidebar: true, listWidthPx: null};
  let targets = {splitRow: null, listCol: null, chatCol: null, rightSidebar: null};
  let resizer = null;
  let drag = null;
  let pendingUpdate = null;
  let lastHref = '';
  let lastScanAt = 0;
  let lastResizerRect = null;
  let observer = null;
  let mutationTimer = null;
  let resizeTimer = null;
  let disposed = false;

  const now = () => Date.now();
  const isConnected = node => Boolean(node && (node.isConnected !== undefined ? node.isConnected : doc.body?.contains?.(node)));

  function ensureStyle() {
    if (!doc?.createElement) return;
    let style = doc.getElementById?.(STYLE_ID) || doc.querySelector?.('#' + STYLE_ID);
    if (!style) {
      style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = RESIZER_CSS;
      (doc.head || doc.documentElement || doc.body)?.appendChild?.(style);
    } else if (style.textContent !== RESIZER_CSS) {
      style.textContent = RESIZER_CSS;
    }
  }

  function clearHiddenRight() {
    if (targets.rightSidebar) {
      try { targets.rightSidebar.removeAttribute?.(HIDDEN_ATTR); } catch {}
    }
    try {
      for (const el of doc.querySelectorAll?.(`[${HIDDEN_ATTR}="1"]`) || []) {
        el.removeAttribute?.(HIDDEN_ATTR);
      }
    } catch {}
  }

  function clearListWidth(exceptNode = null) {
    try {
      for (const el of doc.querySelectorAll?.(`[${LIST_ATTR}="1"]`) || []) {
        if (el === exceptNode) continue;
        el.removeAttribute?.(LIST_ATTR);
        el.style?.removeProperty?.(LIST_VAR);
      }
    } catch {}
    if (targets.listCol && targets.listCol !== exceptNode) {
      try {
        targets.listCol.removeAttribute?.(LIST_ATTR);
        targets.listCol.style?.removeProperty?.(LIST_VAR);
      } catch {}
    }
  }

  function removeResizer() {
    endDrag(false);
    if (resizer) {
      try { resizer.remove?.(); } catch {}
      resizer = null;
    }
    lastResizerRect = null;
    try {
      for (const el of doc.querySelectorAll?.(`[${RESIZER_ATTR}="1"]`) || []) {
        el.remove?.();
      }
    } catch {}
  }

  function clearAll() {
    clearHiddenRight();
    clearListWidth(null);
    removeResizer();
    targets = {splitRow: null, listCol: null, chatCol: null, rightSidebar: null};
  }

  function applyListWidth(widthPx) {
    const listCol = targets.listCol;
    const splitRow = targets.splitRow;
    if (!listCol || !isConnected(listCol)) {
      clearListWidth(null);
      return null;
    }
    clearListWidth(listCol);
    if (widthPx === null || widthPx === undefined) {
      listCol.removeAttribute?.(LIST_ATTR);
      listCol.style?.removeProperty?.(LIST_VAR);
      return null;
    }
    const containerWidth = splitRow?.getBoundingClientRect?.()?.width;
    const clamped = clampMetaListWidthInPage(widthPx, containerWidth);
    if (clamped === null) {
      listCol.removeAttribute?.(LIST_ATTR);
      listCol.style?.removeProperty?.(LIST_VAR);
      return null;
    }
    listCol.setAttribute?.(LIST_ATTR, '1');
    listCol.style?.setProperty?.(LIST_VAR, clamped + 'px');
    return clamped;
  }

  function applyRightSidebar() {
    const rightSidebar = targets.rightSidebar;
    if (!prefs.hideRightSidebar || !rightSidebar || !isConnected(rightSidebar)) {
      clearHiddenRight();
      return;
    }
    try {
      for (const el of doc.querySelectorAll?.(`[${HIDDEN_ATTR}="1"]`) || []) {
        if (el !== rightSidebar) el.removeAttribute?.(HIDDEN_ATTR);
      }
    } catch {}
    rightSidebar.setAttribute?.(HIDDEN_ATTR, '1');
  }

  function positionResizer(overrideRightPx = null) {
    if (!resizer || !targets.listCol || !isConnected(targets.listCol)) return;
    const rect = targets.listCol.getBoundingClientRect?.();
    if (!rect || rect.width < 100 || rect.height < 160) {
      resizer.style.display = 'none';
      return;
    }
    const left = Math.round((overrideRightPx ?? rect.right) - 3);
    const top = Math.round(rect.top);
    const height = Math.round(rect.height);
    if (
      lastResizerRect &&
      lastResizerRect.left === left &&
      lastResizerRect.top === top &&
      lastResizerRect.height === height &&
      resizer.style.display !== 'none'
    ) {
      return;
    }
    lastResizerRect = {left, top, height};
    resizer.style.display = 'flex';
    resizer.style.left = left + 'px';
    resizer.style.top = top + 'px';
    resizer.style.height = height + 'px';
  }

  function commitWidth(widthPx) {
    prefs = {...prefs, listWidthPx: widthPx};
    pendingUpdate = {listWidthPx: widthPx};
    try { onCommitWidth?.(widthPx); } catch {}
  }

  function onPointerMove(event) {
    if (!drag || !targets.listCol || !isConnected(targets.listCol)) return;
    const clientX = Number(event?.clientX);
    if (!Number.isFinite(clientX)) return;
    const delta = clientX - drag.startX;
    if (!drag.moved && Math.abs(delta) < 2) return;
    drag.moved = true;
    const clamped = clampMetaListWidthInPage(drag.startWidth + delta, drag.containerWidth);
    if (clamped === null) return;
    drag.currentWidth = clamped;
    applyListWidth(clamped);
    const rect = targets.listCol.getBoundingClientRect?.();
    positionResizer(rect ? rect.left + clamped : null);
  }

  function endDrag(shouldCommit) {
    if (!drag) return;
    const finished = drag;
    drag = null;
    try { win.removeEventListener?.('pointermove', onPointerMove, true); } catch {}
    try { win.removeEventListener?.('pointerup', onPointerUp, true); } catch {}
    try { win.removeEventListener?.('pointercancel', onPointerCancel, true); } catch {}
    try { resizer?.removeAttribute?.('data-dragging'); } catch {}
    try { doc.documentElement?.removeAttribute?.(RESIZING_ATTR); } catch {}
    if (finished.pointerId !== undefined) {
      try { resizer?.releasePointerCapture?.(finished.pointerId); } catch {}
    }
    if (shouldCommit && finished.moved && finished.currentWidth !== null) {
      commitWidth(finished.currentWidth);
    }
    positionResizer();
  }

  function onPointerUp() {
    endDrag(true);
  }

  function onPointerCancel() {
    endDrag(false);
    applyListWidth(prefs.listWidthPx);
    positionResizer();
  }

  function ensureResizer() {
    if (!targets.listCol || !targets.splitRow || !isConnected(targets.listCol) || !doc.body) {
      removeResizer();
      return;
    }
    if (resizer && isConnected(resizer)) {
      positionResizer();
      return;
    }
    removeResizer();
    const handle = doc.createElement('div');
    handle.setAttribute(RESIZER_ATTR, '1');
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', '调整会话列表宽度（双击恢复默认）');
    handle.title = '拖动调整会话列表宽度，双击恢复默认';
    const line = doc.createElement('div');
    line.className = 'vela-meta-resizer-line';
    handle.appendChild(line);

    handle.addEventListener('pointerdown', event => {
      if (event.button !== undefined && event.button !== 0) return;
      if (!targets.listCol || !targets.splitRow) return;
      const listRect = targets.listCol.getBoundingClientRect?.();
      const rowRect = targets.splitRow.getBoundingClientRect?.();
      if (!listRect || !rowRect || !Number.isFinite(listRect.width) || !Number.isFinite(rowRect.width)) return;
      event.preventDefault?.();
      drag = {
        startX: Number(event.clientX) || 0,
        startWidth: listRect.width,
        containerWidth: rowRect.width,
        currentWidth: null,
        moved: false,
        pointerId: event.pointerId,
      };
      handle.setAttribute('data-dragging', '1');
      doc.documentElement?.setAttribute?.(RESIZING_ATTR, '1');
      if (event.pointerId !== undefined) {
        try { handle.setPointerCapture?.(event.pointerId); } catch {}
      }
      win.addEventListener?.('pointermove', onPointerMove, true);
      win.addEventListener?.('pointerup', onPointerUp, true);
      win.addEventListener?.('pointercancel', onPointerCancel, true);
    });

    handle.addEventListener('dblclick', event => {
      event.preventDefault?.();
      endDrag(false);
      applyListWidth(null);
      commitWidth(null);
      positionResizer();
    });

    doc.body.appendChild(handle);
    resizer = handle;
    positionResizer();
  }

  function sync(force = false) {
    if (disposed) return targets;
    try {
      const href = String(loc?.href || '');
      const hrefChanged = href !== lastHref;
      lastHref = href;

      if (!isMetaInboxPage(doc, loc)) {
        clearAll();
        return targets;
      }

      ensureStyle();

      const rightConnected = isConnected(targets.rightSidebar);
      const listConnected = isConnected(targets.listCol) && isConnected(targets.splitRow);
      const needsRescan = force || hrefChanged || !rightConnected || !listConnected;
      const t = now();

      if (needsRescan && (force || hrefChanged || t - lastScanAt >= 600)) {
        lastScanAt = t;
        const found = findMetaLayoutTargets(doc, win);
        if (found.rightSidebar !== targets.rightSidebar) clearHiddenRight();
        if (found.listCol !== targets.listCol) clearListWidth(found.listCol);
        targets = found;
      }

      applyRightSidebar();
      if (!drag) {
        applyListWidth(prefs.listWidthPx);
        ensureResizer();
      }
    } catch {
      // Defensive silent fallback: never break Meta page if DOM shape changes.
    }
    return targets;
  }

  function isOwnMutation(record) {
    const check = node => Boolean(
      node && node.nodeType === 1 && (
        node.id === STYLE_ID
        || node.getAttribute?.(RESIZER_ATTR) === '1'
        || node.getAttribute?.('data-tk-floating-bar') === '1'
        || node.getAttribute?.('data-tk-outbox') === '1'
        || node.classList?.contains?.('tk-inline-tr')
      ),
    );
    if (check(record.target)) return true;
    const added = Array.from(record.addedNodes || []);
    const removed = Array.from(record.removedNodes || []);
    if (added.length || removed.length) {
      return [...added, ...removed].every(check);
    }
    return false;
  }

  function installObservers() {
    if (typeof win.MutationObserver === 'function' && doc.body && !observer) {
      try {
        observer = new win.MutationObserver(records => {
          if (disposed || drag) return;
          if (records.every(isOwnMutation)) return;
          if (mutationTimer) win.clearTimeout?.(mutationTimer);
          mutationTimer = win.setTimeout?.(() => {
            mutationTimer = null;
            sync(true);
          }, 150);
        });
        observer.observe(doc.body, {childList: true, subtree: true});
      } catch {
        observer = null;
      }
    }
    try {
      win.addEventListener?.('resize', onWindowResize);
    } catch {}
  }

  function onWindowResize() {
    if (disposed || drag) return;
    if (resizeTimer) win.clearTimeout?.(resizeTimer);
    resizeTimer = win.setTimeout?.(() => {
      resizeTimer = null;
      sync(false);
    }, 80);
  }

  function setPrefs(incoming, {authoritative = false} = {}) {
    if (!incoming || typeof incoming !== 'object') return {...prefs};
    const nextHide = typeof incoming.hideRightSidebar === 'boolean'
      ? incoming.hideRightSidebar
      : prefs.hideRightSidebar;
    let nextWidth = prefs.listWidthPx;
    if (authoritative) {
      pendingUpdate = null;
      if (incoming.listWidthPx === null) {
        nextWidth = null;
      } else if (typeof incoming.listWidthPx === 'number' && Number.isFinite(incoming.listWidthPx)) {
        nextWidth = clampMetaListWidthInPage(incoming.listWidthPx);
      }
    } else if (!drag && !pendingUpdate) {
      if (incoming.listWidthPx === null) {
        nextWidth = null;
      } else if (typeof incoming.listWidthPx === 'number' && Number.isFinite(incoming.listWidthPx)) {
        nextWidth = clampMetaListWidthInPage(incoming.listWidthPx);
      }
    }
    const changed = nextHide !== prefs.hideRightSidebar || nextWidth !== prefs.listWidthPx;
    prefs = {hideRightSidebar: nextHide, listWidthPx: nextWidth};
    if (changed || authoritative) sync(true);
    return {...prefs};
  }

  function takePendingUpdate() {
    const out = pendingUpdate;
    pendingUpdate = null;
    return out;
  }

  function dispose() {
    disposed = true;
    if (mutationTimer) win.clearTimeout?.(mutationTimer);
    if (resizeTimer) win.clearTimeout?.(resizeTimer);
    try { observer?.disconnect?.(); } catch {}
    observer = null;
    try { win.removeEventListener?.('resize', onWindowResize); } catch {}
    clearAll();
  }

  installObservers();

  return {
    getPrefs: () => ({...prefs}),
    getTargets: () => ({...targets}),
    getResizer: () => resizer,
    setPrefs,
    sync,
    takePendingUpdate,
    dispose,
  };
}
