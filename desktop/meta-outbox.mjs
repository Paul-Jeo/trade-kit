// Functions are serialized into the Meta page. Only the page adapter supplies their dependencies.
export function metaComposerState(box) {
  let root = box?.[Object.keys(box || {}).find(k => k.startsWith('__reactFiber'))];
  if (!root) return {};
  while (root.return) root = root.return;
  let context;
  try { context = window.require('BizInboxStateContext'); } catch {}
  const stack = [[root.stateNode?.current || root, undefined]];
  for (let i = 0; stack.length && i < 200000; i++) {
    let [fiber, reply] = stack.pop();
    if (fiber.sibling) stack.push([fiber.sibling, reply]);
    const {type, memoizedProps: p} = fiber;
    if (context && type && (type === context || type === context.Provider || type._context === context)
      && p && Object.hasOwn(p, 'value')) reply = p.value?.replyToMessage ?? null;
    if (p?.inputBoxRef?.current === box && typeof p.onInputChange === 'function' && typeof p.onSendMessage === 'function'
      && typeof p.message === 'string' && typeof p.threadID === 'string' && Array.isArray(p.attachments)) {
      return {props: p, reply};
    }
    if (fiber.child) stack.push([fiber.child, reply]);
  }
  return {};
}

export function canDirectSendMeta(chat, text, composer, current, ready) {
  const p = composer.props;
  return !!chat && /^\d+$/.test(chat.pageId) && /^\d+$/.test(chat.threadFbid)
    && current?.pageId === chat.pageId && !!current.db && p?.platform === 'MESSENGER'
    && String(p.pageID) === chat.pageId && p.threadID === 'user:' + chat.threadFbid
    && p.attachments.length === 0 && composer.reply === null
    && !/(https?:\/\/|www\.)\S/i.test(text) && !text.trim().startsWith('/') && ready();
}

export function createMetaOutbox(state, {
  metaContext, readActiveChat, currentPageDb, moduleReady, firstRow, queryRows, i64ToString, i64ToFloat, sameChat,
  findMetaComposer, readMetaComposerText, writeMetaComposer, writeVerified, isMetaCommentBox,
  findMetaSendButton, findMetaSendButtonByPosition,
}) {
  const queues = new Map();
  const receipts = new Set();
  const failures = new Set();
  const translating = new Map();
  const epoch = window.crypto?.randomUUID?.() ?? String(Date.now());
  const modulesReady = () => ['LSFactory', 'LSOptimisticSendMessageV2StoredProcedure', 'LSShape', 'LSIntEnum',
    'LSMailboxType', 'LSMessagingThreadAttributionType', 'MessagePowerUp'].every(moduleReady);
  let sequence = 0;
  let panel;

  function renderFailures() {
    panel?.remove();
    if (!failures.size) return;
    panel = document.createElement('section');
    panel.setAttribute('data-tk-outbox', '1');
    panel.style.cssText = 'position:fixed;right:16px;top:64px;z-index:2147483647;max-width:340px;max-height:50vh;overflow:auto;'
      + 'background:#ffffff;color:#202c33;padding:12px;border:1px solid #cdd6df;border-radius:8px;overflow-wrap:anywhere';
    for (const item of failures) {
      const row = document.createElement('div');
      row.textContent = (item.chat.peerName || item.chat.peerJid) + ' · ' + item.reason + '  ' + item.sourceText;
      function button(label, action) {
        const b = document.createElement('button');
        b.textContent = label;
        b.type = 'button';
        b.addEventListener('click', event => {
          if (!event.isTrusted) return;
          failures.delete(item);
          action();
          renderFailures();
        });
        row.appendChild(b);
      }
      if (!item.submitted) button('重试', () => {
        if (item.translate && !state.config.enabled) return fail(item, '请先开启发送翻译');
        enqueue(item);
      });
      button('删除', () => {});
      panel.appendChild(row);
    }
    document.body.appendChild(panel);
  }

  function fail(item, reason) {
    item.reason = reason;
    failures.add(item);
    renderFailures();
  }

  function ownerMatches(item) {
    const ctx = metaContext();
    return ctx.waState === 'ready' && ctx.waJid === item.chat.waJid && ctx.pageId === item.chat.pageId;
  }

  async function sendDirect(item, text) {
    const {pageId, threadFbid} = item.chat;
    const current = currentPageDb();
    if (current?.pageId !== pageId || !modulesReady()) throw new Error('请切回原主页后重试');
    const {db} = current;
    const get = name => window.require(name);
    const i64 = get('I64');
    const thread = await firstRow(db.tables.threads, i64.of_string(threadFbid));
    if (!thread || i64ToString(thread.threadKey) !== threadFbid || !ownerMatches(item) || currentPageDb()?.db !== db) {
      throw new Error('会话已切换，请核对后重试');
    }
    const result = await db.runInTransaction(async tx => {
      if (!ownerMatches(item) || currentPageDb()?.db !== db) throw new Error('主页已切换');
      const params = {
        senderId: i64.of_string(pageId), threadKey: thread.threadKey,
        threadType: thread.threadType ?? get('LSIntEnum').ofNumber(1),
        mailboxType: i64.of_int32(get('LSMailboxType').MESSENGER), text,
        extraSendMessageParams: get('LSShape').ofRecord({
          source: i64.of_int32(get('LSMessagingThreadAttributionType').UNIFIED_BUSINESS_INBOX),
          calculate_denormalizations: false, power_up_style: get('LSIntEnum').ofNumber(get('MessagePowerUp').NONE),
          mark_read: true,
        }),
      };
      item.submitted = true;
      return get('LSOptimisticSendMessageV2StoredProcedure')(get('LSFactory')(tx), params);
    }, 'readwrite', 'ui', undefined, 'trade-kit-send');
    const id = Array.isArray(result?.[0]) ? i64ToString(result[0]) : String(result?.[0] ?? '');
    if (!id) throw new Error('请到会话中核对发送结果');
    receipts.add({item, id, db, threadKey: thread.threadKey, deadline: Date.now() + 60000});
  }

  function receiptOutcome(row, id) {
    if (!row) return '';
    const status = row.sendStatus == null ? -1 : i64ToFloat(row.sendStatus);
    if (status === 4) return 'failed';
    const msgId = String(row.messageId || '');
    return status === 2 && msgId && msgId !== id && msgId !== 'mid.$' + id ? 'sent' : '';
  }

  function unconfirmed(receipt) {
    if (receipts.delete(receipt)) fail(receipt.item, '未收到 Meta 发送回执，请到会话中核对发送结果');
  }

  async function checkReceipt(receipt) {
    if (Date.now() >= receipt.deadline) return unconfirmed(receipt);
    const readyToSettleSwap = receipt.swapped === 2 && receipt.oldDone;
    if (receipt.checking || (!readyToSettleSwap && Date.now() < receipt.next)) return;
    receipt.checking = true;
    receipt.next = Date.now() + 300;
    const {item, id, db, threadKey} = receipt;
    try {
      let currentDb;
      try {
        currentDb = window.require('LSBizInboxDbSingleton').getDB();
      } catch {
        return;
      }
      if (currentDb !== db) {
        if (!receipt.swapped) {
          receipt.swapped = 1;
          return;
        }
        if (receipt.swapped === 1) {
          receipt.swapped = 2;
          void queryRows(db.tables.messages, threadKey).then(rows => {
            const row = rows.find(m => String(m.offlineThreadingId || '') === id);
            receipt.oldOutcome = receiptOutcome(row, id);
            receipt.oldDone = true;
          }, () => {
            receipt.oldDone = true;
          });
          return;
        }
        receipts.delete(receipt);
        if (receipt.oldOutcome === 'sent') state.syncRevision++;
        else if (receipt.oldOutcome === 'failed') fail(item, 'Meta 报告发送失败，请在原会话处理');
        else fail(item, '离开了这个主页的收件箱，没法确认是否发出');
        return;
      }
      const rows = await queryRows(db.tables.messages, threadKey);
      if (!receipts.has(receipt)) return;
      if (Date.now() >= receipt.deadline) return unconfirmed(receipt);
      const row = rows.find(m => String(m.offlineThreadingId || '') === id);
      if (!row) {
        receipt.missing = (receipt.missing || 0) + 1;
        if (receipt.missing >= 3) unconfirmed(receipt);
        return;
      }
      receipt.missing = 0;
      const outcome = receiptOutcome(row, id);
      if (outcome === 'failed') {
        receipts.delete(receipt);
        fail(item, 'Meta 报告发送失败，请在原会话处理');
      } else if (outcome === 'sent') {
        receipts.delete(receipt);
        state.syncRevision++;
      }
    } catch {
      // A transient database error is not a send failure. Keep tracking the original submission.
    } finally {
      receipt.checking = false;
    }
  }

  function matches(item) {
    if (!ownerMatches(item) || findMetaComposer() !== item.box) return false;
    if (item.chat.peerJid ? !sameChat(item.chat) : readActiveChat()) return false;
    const current = metaComposerState(item.box);
    const {props} = item.composer;
    if (props?.platform === 'MESSENGER' && item.chat.peerJid
      && (String(props.pageID) !== item.chat.pageId || props.threadID !== 'user:' + item.chat.threadFbid)) return false;
    return current.reply === item.composer.reply && current.props?.threadID === props?.threadID
      && current.props?.pageID === props?.pageID && current.props?.platform === props?.platform
      && (!props || (current.props.attachments.length === item.attachments.length
        && item.attachments.every((a, i) => a === current.props.attachments[i])));
  }

  async function sendNative(item, text) {
    const box = item.box;
    const valid = () => matches(item);
    if (!valid() || readMetaComposerText(box) !== item.sourceText) throw new Error('会话或草稿已变更');
    if (text !== item.sourceText && !await writeVerified(box, text, valid, item.sourceText)) throw new Error('无法填入译文');
    const comment = isMetaCommentBox(box);
    const deadline = Date.now() + 2000;
    do {
      await state.wait(16);
      if (!valid() || readMetaComposerText(box) !== text.trim()) throw new Error('会话或草稿已变更');
      if (text !== item.sourceText && metaComposerState(box).props?.message?.trim() === item.sourceText) continue;
      const button = !comment && (findMetaSendButton(box) || findMetaSendButtonByPosition(box));
      if (button && button.getAttribute('aria-disabled') !== 'true' && !button.disabled) {
        item.submitted = true;
        button.click();
      } else if (comment) {
        item.submitted = true;
        for (const type of ['keydown', 'keyup']) {
          box.dispatchEvent(new KeyboardEvent(type, {key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
            bubbles: true, cancelable: true, composed: true}));
        }
      }
    } while (!item.submitted && Date.now() < deadline);
    if (!item.submitted) {
      if (valid() && readMetaComposerText(box) === text.trim()) writeMetaComposer(item.sourceText, box);
      throw new Error('找不到发送按钮');
    }
    const until = Date.now() + 2000;
    while (readMetaComposerText(box) && Date.now() < until) await state.wait(30);
    if (readMetaComposerText(box)) throw new Error('请到会话中核对发送结果');
    state.syncRevision++;
  }

  async function drain(key, queue) {
    while (queue.length) {
      const item = queue[0];
      try {
        if (!ownerMatches(item)) throw new Error('请切回原主页后重试');
        let text = item.text;
        if (item.translate && !text) {
          const id = epoch + '-' + ++sequence;
          text = await new Promise(resolve => translating.set(id, {item, resolve, sent: false}));
        }
        if (item.translate && (typeof text !== 'string' || !text.trim() || text.trim() === item.sourceText || !state.config.enabled)) {
          item.text = '';
          throw new Error('翻译失败，未发送');
        }
        if (!ownerMatches(item)) throw new Error('请切回原主页后重试');
        if (item.direct) await sendDirect(item, text);
        else await sendNative(item, text);
      } catch (error) {
        fail(item, item.submitted ? '请到会话中核对发送结果' : error.message);
      }
      queue.shift();
    }
    queues.delete(key);
  }

  function enqueue(item) {
    const key = item.chat.waJid + '/' + item.chat.peerJid;
    let queue = queues.get(key);
    if (!queue) queues.set(key, queue = []);
    queue.push(item);
    if (queue.length === 1) void drain(key, queue);
  }

  return {
    pending: chat => queues.get(chat.waJid + '/' + chat.peerJid),
    hasOutgoing: () => !!(queues.size || receipts.size || failures.size),
    submit(chat, box, sourceText, translate, text) {
      const composer = metaComposerState(box);
      const direct = canDirectSendMeta(chat, sourceText, composer, currentPageDb(), modulesReady);
      const config = state.config;
      const item = {chat, sourceText, translate, text, direct, targetLang: config.resolvedLang || 'en',
        tone: config.tone || 'standard', threadId: config.waJid === chat.waJid && config.peerJid === chat.peerJid ? config.threadId : undefined};
      if (!direct) {
        Object.assign(item, {box, composer, attachments: [...(composer.props?.attachments || [])]});
      } else if (!writeMetaComposer('', box) || readMetaComposerText(box)) {
        return fail({...item, submitted: true}, '未能清空输入框，请核对草稿');
      }
      enqueue(item);
    },
    peek(waJid) {
      for (const receipt of receipts) void checkReceipt(receipt);
      const jobs = [];
      for (const [id, job] of translating) {
        if (job.sent) continue;
        const {chat, sourceText, threadId, targetLang, tone} = job.item;
        if (chat.waJid !== waJid) {
          translating.delete(id);
          job.resolve('');
          continue;
        }
        job.sent = true;
        jobs.push({id, waJid, peerJid: chat.peerJid, sourceText, threadId, targetLang, tone});
      }
      return jobs;
    },
    result({id, translatedText}) {
      const pending = translating.get(id);
      if (!pending?.sent) return;
      translating.delete(id);
      pending.resolve(translatedText);
    },
  };
}
