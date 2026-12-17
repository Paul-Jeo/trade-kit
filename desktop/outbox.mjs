// A conservative check before forwarding automatic quotes. Only explicit commercial tokens are compared.
export function quoteWarning(source, translation, lang) {
  const prepare = text => text.normalize('NFKC').toUpperCase()
    .replace(/美元|美金|US\s*\$|\$/g, ' USD ').replace(/欧元|€/g, ' EUR ')
    .replace(/人民币|元人民币|\bRMB\b/g, ' CNY ').replace(/越南盾|₫/g, ' VND ')
    .replace(/菲律宾比索|₱/g, ' PHP ').replace(/千瓦/g, ' KW ').replace(/瓦特?/g, ' W ');
  const original = prepare(source);
  const target = prepare(translation);
  const canonical = (value, comma) => {
    const sep = comma ? '.' : ',';
    const parts = value.split(sep);
    if (parts.length > 1 && parts[0] !== '0' && parts.slice(1).every(part => /^\d{3}(?:[.,]\d+)?$/.test(part))) {
      value = parts.join('');
    }
    return value.replace(',', '.').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  };
  const numbers = (text, comma) => (text.match(/\d+(?:[.,]\d+)*/g) || [])
    .map(value => canonical(value, comma)).sort().join('|');
  const terms = text => (text.match(/(?<![A-Z])(?:USD|EUR|CNY|PHP|VND|GBP|AED|JPY|FOB|CIF|CFR|EXW|DDP|DAP|FCA|CIP|CPT|DAT|FAS|DPU)(?![A-Z])/g) || []).sort().join('|');
  const units = (text, comma) => [...text.matchAll(/(\d+(?:[.,]\d+)*)\s*(MW|KW|W|KWH|WH|ML|KG|MM|CM|HQ|%)(?![A-Z])/g)]
    .map(m => canonical(m[1], comma) + m[2]).sort().join('|');
  const perUnit = text => text.match(/(?:每|\/|PER\s+)\s*(MW|KW|W|KWH|WH|KG)(?![A-Z])/i)?.[1];
  const models = text => (text.match(/\b[A-Z]{2,}[-/]?\d+[A-Z0-9]*(?:[-/][A-Z0-9]+)*\b/g) || [])
    .filter(value => !/^(?:USD|EUR|CNY|PHP|VND|GBP|AED|JPY)\d/.test(value));
  if (terms(original) !== terms(target)) return '请核对币种或贸易条款';
  if (models(original).some(model => !target.includes(model))) return '请核对产品型号';
  const comma = ['de', 'fr', 'vi', 'id', 'pt', 'es', 'ru'].includes(lang);
  if (units(original, false) !== units(target, comma)
    || (perUnit(original) && perUnit(target) && perUnit(original) !== perUnit(target))) return '请核对计量单位';
  if (numbers(original, false) !== numbers(target, comma)) {
    return '请核对金额或数量';
  }
  return '';
}

// Serialized with the WhatsApp watcher. Only the trusted input listeners hold submit().
export function createOutbox(context, settings, clear, mount) {
  const queues = new Map();
  const failures = new Set();
  const translating = new Map();
  let owner = '';
  let panel;
  let notice = '';
  let sequence = 0;
  const epoch = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  const count = () => [...queues.values()].reduce((n, list) => n + list.length, 0);
  const sender = ctx => ctx.load('WAWebSendTextMsgChatAction')?.sendTextMsgToChat;
  const valid = (task, ctx) => owner === task.waJid && ctx.waJid === owner && ctx.jid(task.chat.id) === task.peerJid;
  const first = task => queues.get(task.peerJid)?.[0] === task;

  function draw() {
    panel?.remove();
    panel = null;
    const footer = document.querySelector('#main footer');
    if (!footer?.parentNode || !owner || context().waJid !== owner) return;
    const pending = count();
    if (!pending && !failures.size && !notice) return;
    const dark = document.body?.classList?.contains('dark');
    const muted = dark ? '#c0ccd4' : '#425466';
    const warning = dark ? '#ffcb87' : '#92400e';
    const el = (tag, text, style) => {
      const node = document.createElement(tag);
      node.textContent = text;
      node.style.cssText = style;
      return node;
    };
    panel = el('section', '', 'padding:8px 12px;box-sizing:border-box;max-height:min(28vh,200px);overflow:auto;'
      + 'font:13.5px/1.45 "Segoe UI",sans-serif;overflow-wrap:anywhere;border-radius:8px;'
      + 'background:' + (dark ? '#202c33' : '#fff') + ';color:' + muted + ';');
    panel.setAttribute('data-tk-outbox', '1');
    panel.setAttribute('aria-live', 'polite');
    const title = [notice, pending ? pending + ' 条正在发送' : '', failures.size ? failures.size + ' 条待处理' : ''].filter(Boolean);
    panel.appendChild(el('div', title.join(' · '), 'font-weight:600;color:' + (failures.size || notice ? warning : muted)));
    const action = (row, label, fn) => {
      const button = el('button', label, 'min-height:32px;cursor:pointer;font:inherit;padding:4px 8px;'
        + 'background:transparent;border:0;color:inherit;text-decoration:underline;text-underline-offset:3px');
      button.type = 'button';
      button.addEventListener('mousedown', e => e.preventDefault());
      button.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        if (e.isTrusted && owner === context().waJid) fn();
      });
      row.appendChild(button);
    };
    for (const task of failures) {
      const row = el('div', '', 'display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:4px');
      const detail = el('div', '', 'min-width:0;flex:1 1 160px');
      detail.appendChild(el('strong', task.name + ' · ' + task.error, 'font-size:12px;display:block'));
      const source = el('div', task.sourceText, 'white-space:pre-wrap;max-height:64px;overflow:auto');
      source.dir = 'auto';
      detail.appendChild(source);
      row.appendChild(detail);
      if (settings().enabled) action(row, '重发', () => {
        if (!failures.has(task) || !settings().enabled || !valid(task, context())) return;
        if (task.uncertain && !window.confirm('请先核对聊天记录。确定要再次发给' + task.name + '吗？')) return;
        failures.delete(task);
        enqueue({...task, error: '', uncertain: false, text: task.edited || task.raw ? task.text : ''});
      });
      action(row, '删除', () => { failures.delete(task); notice = ''; draw(); });
      panel.appendChild(row);
    }
    mount(footer, panel, true);
  }

  function finish(task, error = '', uncertain = false) {
    if (!first(task)) return;
    const list = queues.get(task.peerJid);
    list.shift();
    translating.delete(task.id);
    if (!list.length) queues.delete(task.peerJid);
    if (error && owner === task.waJid) {
      task.error = error;
      task.uncertain = uncertain;
      failures.add(task);
    }
    draw();
    if (list.length) start(list[0]);
  }

  async function dispatch(task) {
    const ctx = context();
    if (!first(task) || !valid(task, ctx)) return finish(task, '会话已变更，未发送');
    if (!settings().enabled) return finish(task, '翻译已关闭，未发送');
    if (!task.text || task.text.length > 16000) return finish(task, '翻译不完整，未发送');
    if (!task.edited && !task.raw) {
      const same = task.text.normalize().trim() === task.sourceText.normalize().trim();
      if (same || (task.targetLang !== 'ja' && /\p{Script=Han}/u.test(task.text))) {
        return finish(task, '翻译不完整，未发送');
      }
    }
    const warning = !task.raw && quoteWarning(task.sourceText, task.text, task.targetLang);
    if (warning) return finish(task, warning + '，未发送');
    const send = sender(ctx);
    if (typeof send !== 'function') return finish(task, '当前无法发送');
    task.sending = true;
    try {
      const result = await send(task.chat, task.text, task.quote ? {quotedMsg: task.quote} : {});
      if (result === false) return finish(task, '发送失败');
      finish(task);
    } catch {
      finish(task, '未确认发送，请核对记录', true);
    }
  }

  function start(task) {
    if (task.text) return void dispatch(task);
    translating.set(task.id, task);
  }

  function enqueue(task) {
    notice = '';
    task.id = epoch + '-' + ++sequence;
    task.sending = false;
    task.requested = null;
    const list = queues.get(task.peerJid) || [];
    queues.set(task.peerJid, list);
    list.push(task);
    draw();
    if (list.length === 1) start(task);
  }

  function submit(cur, text, edited, raw = false) {
    const ctx = context();
    const config = settings();
    if (!ctx.direct(cur.peerJid) || typeof sender(ctx) !== 'function') return false;
    if (raw && !queues.has(cur.peerJid)) return false;
    const reject = reason => { notice = reason; draw(); return true; };
    if (!ctx.active || ctx.waJid !== owner || owner !== cur.waJid || ctx.activeChat?.peerJid !== cur.peerJid
      || !config.enabled) return reject('会话已变化，请确认后再发');
    if (count() + failures.size >= 50) return reject('待处理的消息较多，请先处理后再发');
    const same = config.peerJid === cur.peerJid && config.waJid === owner;
    const targetLang = config.targetLang === 'follow' ? same && config.resolvedLang : config.targetLang;
    if (!targetLang && !raw) return reject('正在确认客户语言，请稍后再发');
    const chat = ctx.active;
    const task = {chat, quote: chat.composeQuotedMsg, waJid: owner, peerJid: cur.peerJid,
      name: ctx.activeChat.peerName || ctx.activeChat.peerPhone || cur.peerJid.split('@')[0],
      sourceText: cur.sourceText, threadId: same ? config.threadId : undefined,
      targetLang, tone: config.tone, text, edited, raw};
    const commit = ok => {
      if (!ok) return reject('输入框未清空，消息未发送');
      const now = context();
      if (!now.active || now.waJid !== owner || owner !== task.waJid || now.activeChat?.peerJid !== task.peerJid
        || !settings().enabled) return reject('会话已变化，请确认后再发');
      if (task.quote && chat.composeQuotedMsg === task.quote) {
        try { chat.composeQuotedMsg = null; } catch {
          task.error = '请先取消引用，消息未发送';
          failures.add(task);
          draw();
          return true;
        }
      }
      enqueue(task);
      return true;
    };
    const cleared = clear(cur, commit);
    if (cleared === 'pending') return true;
    return commit(Boolean(cleared));
  }

  function clearNotice() {
    if (!notice) return;
    notice = '';
    draw();
  }

  function peek(waJid) {
    if (owner !== waJid) {
      owner = waJid;
      queues.clear();
      failures.clear();
      translating.clear();
      notice = '';
      draw();
    }
    if (!settings().enabled && queues.size) {
      for (const [peer, list] of queues) {
        for (const task of list) {
          if (task.sending) continue;
          translating.delete(task.id);
          task.error = '翻译已关闭，未发送';
          failures.add(task);
        }
        if (list[0].sending) list.splice(1);
        else queues.delete(peer);
      }
      draw();
    }
    if (panel?.isConnected === false || (!panel && (hasWork() || notice))) draw();
    const requests = [];
    for (const task of translating.values()) {
      if (task.requested && Date.now() - task.requested >= 35000) {
        finish(task, '翻译超时，未发送');
      } else if (!task.requested) {
        task.requested = Date.now();
        const {id, peerJid, threadId, sourceText, targetLang, tone} = task;
        requests.push({id, waJid, peerJid, threadId, sourceText, targetLang, tone});
      }
    }
    return requests;
  }

  function complete({id, translatedText}) {
    const task = translating.get(id);
    if (!task || !task.requested) return;
    translating.delete(id);
    task.text = typeof translatedText === 'string' ? translatedText.trim() : '';
    if (!task.text) return finish(task, '翻译失败，未发送');
    void dispatch(task);
  }

  const hasWork = () => Boolean(queues.size || failures.size);
  window.addEventListener?.('beforeunload', event => {
    if (!hasWork()) return;
    event.preventDefault();
    event.returnValue = '还有消息待处理';
  });
  return {submit, peek, complete, hasWork, draw, clearNotice};
}
