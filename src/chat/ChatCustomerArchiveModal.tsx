import {useCallback, useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  ArrowsLeftRight,
  Check,
  Copy,
  DownloadSimple,
  EnvelopeSimple,
  FileText,
  Globe,
  LinkBreak,
  MapPin,
  Phone,
} from '@phosphor-icons/react';
import type {ChatCustomerDetail, ChatThread} from '../chat-types';
import type {CrmEvent} from '../crm-domain';
import {phase3} from '../features';
import {fetchCustomerTimeline, type CrmDocument} from '../shared/crm-client';
import {isAbortError, useCrmStore} from '../shared/crm-store';
import {CRM_EVENT_KIND_LABELS, formatCrmTime} from '../shared/crm-view-model';
import {Btn, Modal} from '../shared/ui';
import {formatFileSize, mediaDownloadUrl} from './chat-utils';

type ArchiveTab = 'timeline' | 'documents' | 'contact';

function documentStatusMeta(status: CrmDocument['status']): {label: string; tone: 'ok' | 'warn' | 'neutral'} {
  switch (status) {
    case 'parsed':
      return {label: '已解析', tone: 'ok'};
    case 'metadata_only':
      return {label: '仅元数据', tone: 'neutral'};
    case 'oversized':
      return {label: '超限未解析', tone: 'warn'};
    case 'encrypted':
      return {label: '加密文件', tone: 'warn'};
    case 'unsupported':
      return {label: '暂不支持', tone: 'neutral'};
    case 'failed':
      return {label: '解析失败', tone: 'warn'};
    default:
      return {label: '待解析', tone: 'neutral'};
  }
}

function formatDocumentMeta(doc: CrmDocument): string {
  const parts: string[] = [];
  if (doc.sizeBytes > 0) parts.push(formatFileSize(doc.sizeBytes));
  if (typeof doc.metadata.pages === 'number') parts.push(`${doc.metadata.pages} 页`);
  if (typeof doc.metadata.sheets === 'number') parts.push(`${doc.metadata.sheets} 个工作表`);
  if (typeof doc.metadata.width === 'number' && typeof doc.metadata.height === 'number') {
    parts.push(`${doc.metadata.width}×${doc.metadata.height}`);
  }
  return parts.join(' · ');
}

export function ChatCustomerArchiveModal({
  thread,
  customerId,
  customerName,
  linkedCustomer,
  displayPhone,
  linkedPreference,
  documents,
  documentsError,
  documentsLoading = false,
  copiedFieldKey,
  linkingCustomer,
  onRetryDocuments,
  onCopyField,
  onOpenLinkModal,
  onUnlinkCustomer,
  onClose,
}: {
  thread: ChatThread;
  customerId: string;
  customerName: string;
  linkedCustomer: ChatCustomerDetail | null;
  displayPhone: string;
  linkedPreference: string;
  documents: CrmDocument[];
  documentsError: string;
  documentsLoading?: boolean;
  copiedFieldKey: string;
  linkingCustomer: boolean;
  onRetryDocuments: () => Promise<void>;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
  onOpenLinkModal: (thread: ChatThread) => void;
  onUnlinkCustomer: (threadId: string) => void;
  onClose: () => void;
}) {
  const crm = useCrmStore();
  const [tab, setTab] = useState<ArchiveTab>('timeline');
  const [events, setEvents] = useState<CrmEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const seqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadTimeline = useCallback(
    async (cursor?: string) => {
      const append = Boolean(cursor);
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const seq = ++seqRef.current;

      if (append) setLoadingMore(true);
      else setLoading(true);
      setError('');

      try {
        const res = await crm.trackRequest(signal => {
          const onParentAbort = () => ctrl.abort();
          signal.addEventListener('abort', onParentAbort, {once: true});
          return fetchCustomerTimeline(customerId, {limit: 20, cursor}, ctrl.signal).finally(() => {
            signal.removeEventListener('abort', onParentAbort);
          });
        });
        if (seq !== seqRef.current || ctrl.signal.aborted) return;
        setEvents(prev => (append ? [...prev, ...res.events] : res.events));
        setNextCursor(res.nextCursor);
      } catch (err) {
        if (seq !== seqRef.current || isAbortError(err)) return;
        setError(err instanceof Error && err.message ? err.message : '跟进时间线暂时无法读取，请稍后重试');
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [crm.trackRequest, customerId],
  );

  useEffect(() => {
    void loadTimeline();
    return () => {
      seqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [loadTimeline, crm.eventsRevision]);

  return (
    <Modal
      wide
      title={customerName}
      subtitle="完整档案 · 跟进时间线、往来文档与联系方式"
      onClose={onClose}
      className="chat-archive-modal"
    >
      <div className="chat-archive-tabs" role="tablist" aria-label="完整档案分页">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'timeline'}
          className={`chat-archive-tab${tab === 'timeline' ? ' is-active' : ''}`}
          onClick={() => setTab('timeline')}
        >
          跟进时间线
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'documents'}
          className={`chat-archive-tab${tab === 'documents' ? ' is-active' : ''}`}
          onClick={() => setTab('documents')}
        >
          往来文档{documents.length > 0 ? `（${documents.length}）` : ''}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'contact'}
          className={`chat-archive-tab${tab === 'contact' ? ' is-active' : ''}`}
          onClick={() => setTab('contact')}
        >
          联系与换绑
        </button>
      </div>

      <div className="chat-archive-panel">
        {tab === 'timeline' && (
          <div className="chat-archive-timeline">
            {error && (
              <div className="chat-rp-alert" role="alert">
                <span>{error}</span>
                <Btn quiet onClick={() => void loadTimeline()}>重试</Btn>
              </div>
            )}
            {loading && events.length === 0 ? (
              <p className="chat-rp-empty-line" role="status">正在读取跟进时间线…</p>
            ) : events.length === 0 && !error ? (
              <p className="chat-rp-empty-line">暂无跟进与阶段变更记录</p>
            ) : (
              <>
                <ol className="chat-archive-event-list">
                  {events.map(ev => (
                    <li key={ev.id} className="chat-archive-event-item">
                      <div className="chat-archive-event-head">
                        <span className="chat-archive-event-kind">
                          {CRM_EVENT_KIND_LABELS[ev.kind] ?? ev.kind}
                        </span>
                        {ev.channel && <span className="chat-archive-event-channel">{ev.channel}</span>}
                        <span className="chat-archive-event-time">
                          {formatCrmTime(ev.occurredAt ?? ev.recordedAt)}
                        </span>
                      </div>
                      <p className="chat-archive-event-summary">{ev.summary}</p>
                      {ev.detail && (
                        <p className="chat-archive-event-detail pre-wrap">{ev.detail}</p>
                      )}
                      {ev.actor && <span className="chat-archive-event-actor">记录人：{ev.actor}</span>}
                    </li>
                  ))}
                </ol>
                {nextCursor && (
                  <div className="chat-archive-more">
                    <Btn
                      quiet
                      disabled={loadingMore}
                      onClick={() => void loadTimeline(nextCursor)}
                    >
                      {loadingMore ? '加载中…' : '加载更早记录'}
                    </Btn>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'documents' && (
          <div className="chat-archive-docs">
            {documentsError && (
              <div className="chat-rp-alert" role="alert">
                <span>{documentsError}</span>
                <Btn quiet disabled={documentsLoading} onClick={() => void onRetryDocuments()}>
                  {documentsLoading ? '重试中…' : '重试'}
                </Btn>
              </div>
            )}
            {documentsLoading && documents.length === 0 ? (
              <p className="chat-rp-empty-line" role="status">正在读取往来文档…</p>
            ) : documents.length === 0 && !documentsError ? (
              <p className="chat-rp-empty-line">该客户暂无已上传的往来文档</p>
            ) : (
              <ul className="chat-archive-doc-list">
                {documents.map(doc => {
                  const status = documentStatusMeta(doc.status);
                  const meta = formatDocumentMeta(doc);
                  return (
                    <li key={doc.mediaId} className="chat-archive-doc-item">
                      <div className="chat-archive-doc-main">
                        <FileText size={16} className="chat-archive-doc-icon" aria-hidden/>
                        <div className="chat-archive-doc-info">
                          <div className="chat-archive-doc-top">
                            <strong className="chat-archive-doc-name" title={doc.filename}>
                              {doc.filename || '未命名附件'}
                            </strong>
                            <span className={`chat-tag is-${status.tone}`}>{status.label}</span>
                          </div>
                          {meta && <span className="chat-archive-doc-meta">{meta}</span>}
                          {doc.uncoveredReason && (
                            <p className="chat-archive-doc-note">{doc.uncoveredReason}</p>
                          )}
                        </div>
                        <a
                          className="icon-btn chat-archive-doc-download"
                          href={mediaDownloadUrl(doc.mediaId)}
                          download={doc.filename || 'attachment'}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`下载 ${doc.filename || '附件'}`}
                          title="下载原文件"
                        >
                          <DownloadSimple size={15} aria-hidden/>
                        </a>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {tab === 'contact' && (
          <div className="chat-archive-contact">
            <div className="chat-rp-contact-rows">
              {displayPhone && (
                <div className="chat-rp-contact-row">
                  <Phone size={14} className="chat-rp-contact-icon" aria-hidden/>
                  <span className="chat-rp-contact-val mono" title={displayPhone}>
                    {displayPhone}
                  </span>
                  <button
                    type="button"
                    className="icon-btn chat-rp-copy-btn"
                    aria-label="复制电话"
                    onClick={() => onCopyField('phone', displayPhone, '电话')}
                  >
                    {copiedFieldKey === 'phone' ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                  </button>
                </div>
              )}
              {linkedCustomer?.email && (
                <div className="chat-rp-contact-row">
                  <EnvelopeSimple size={14} className="chat-rp-contact-icon" aria-hidden/>
                  <span className="chat-rp-contact-val" title={linkedCustomer.email}>
                    {linkedCustomer.email}
                  </span>
                  <button
                    type="button"
                    className="icon-btn chat-rp-copy-btn"
                    aria-label="复制邮箱"
                    onClick={() => onCopyField('email', linkedCustomer.email, '邮箱')}
                  >
                    {copiedFieldKey === 'email' ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                  </button>
                </div>
              )}
              {linkedCustomer?.address && (
                <div className="chat-rp-contact-row">
                  <MapPin size={14} className="chat-rp-contact-icon" aria-hidden/>
                  <span className="chat-rp-contact-val" title={linkedCustomer.address}>
                    {linkedCustomer.address}
                  </span>
                  <button
                    type="button"
                    className="icon-btn chat-rp-copy-btn"
                    aria-label="复制地址"
                    onClick={() => onCopyField('address', linkedCustomer.address, '地址')}
                  >
                    {copiedFieldKey === 'address' ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                  </button>
                </div>
              )}
              {linkedPreference && (
                <div className="chat-rp-contact-row">
                  <Globe size={14} className="chat-rp-contact-icon" aria-hidden/>
                  <span className="chat-rp-contact-val">{linkedPreference}</span>
                </div>
              )}
              {!displayPhone && !linkedCustomer?.email && !linkedCustomer?.address && !linkedPreference && (
                <p className="chat-rp-empty-line">暂无登记的联系方式</p>
              )}
            </div>

            <div className="chat-archive-binding-actions">
              <Btn
                disabled={linkingCustomer}
                onClick={() => {
                  onClose();
                  onOpenLinkModal(thread);
                }}
              >
                <ArrowsLeftRight size={14} aria-hidden/>
                更换客户
              </Btn>
              <Btn
                danger
                disabled={linkingCustomer}
                onClick={() => {
                  onClose();
                  onUnlinkCustomer(thread.id);
                }}
              >
                <LinkBreak size={14} aria-hidden/>
                解绑客户
              </Btn>
              {phase3.enabled && (
                <Link className="btn" to="/customers" onClick={onClose}>
                  <ArrowSquareOut size={14} aria-hidden/>
                  去客户页
                </Link>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="modal-actions">
        <Btn onClick={onClose}>关闭</Btn>
      </div>
    </Modal>
  );
}
