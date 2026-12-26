import {Link} from 'react-router-dom';
import type {BotCrmUpdate, BotOrderPrefillProposal} from '../bot-types';
import type {ReplyDraftView} from './needs-you-helpers';

export function threadChatUrl(platform: string, threadId: string, reminderId?: string): string {
  const params = new URLSearchParams({platform, thread: threadId});
  if (reminderId) params.set('reminder', reminderId);
  return `/chat?${params.toString()}`;
}

export function customerDetailUrl(customerId: string): string {
  return `/customers?customer=${encodeURIComponent(customerId)}`;
}

export function RecentAutomation({crmUpdates, activationDrafts, appliedPrefills}: {
  crmUpdates: readonly BotCrmUpdate[];
  activationDrafts: readonly ReplyDraftView[];
  appliedPrefills: readonly BotOrderPrefillProposal[];
}) {
  const recent = crmUpdates.filter(update => !update.undoneAt).slice(0, 4);
  if (!recent.length && !activationDrafts.length && !appliedPrefills.length) return null;
  return (
    <section className="bots-home-section" aria-label="最近自动整理">
      <div className="bots-home-section-head"><h3>最近自动整理</h3></div>
      {recent.map(update => (
        <div className="bots-ny-silent-item" key={update.jobId}>
          <span className="bots-ny-silent-copy" title={update.summary || update.customerName}>
            <strong>{update.customerName}</strong>
            <span className="bots-ny-silent-reason">{update.appliedFields.join('、')}</span>
          </span>
          <Link className="bots-item-link" to={customerDetailUrl(update.customerId)}>查看客户</Link>
        </div>
      ))}
      {activationDrafts.map(draft => draft.platform && draft.threadId && (
        <div className="bots-ny-silent-item" key={draft.key}>
          <span className="bots-ny-silent-copy">{draft.customerName} · 激活草稿</span>
          <Link className="bots-item-link" to={threadChatUrl(draft.platform, draft.threadId)}>查看聊天</Link>
        </div>
      ))}
      {appliedPrefills.map(proposal => proposal.appliedQuoteId && (
        <div className="bots-ny-silent-item" key={proposal.runId}>
          <span className="bots-ny-silent-copy">{proposal.customerName || proposal.peerName} · 已建单</span>
          <Link className="bots-item-link" to={`/orders/${encodeURIComponent(proposal.appliedQuoteId)}/preview`}>查看订单</Link>
        </div>
      ))}
    </section>
  );
}
