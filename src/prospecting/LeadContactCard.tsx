import {useEffect, useState} from 'react';
import {
  ArrowSquareOut,
  Check,
  Globe,
  LinkSimple,
  MapPin,
  User,
} from '@phosphor-icons/react';
import type {LeadDossier, LeadEnrichmentStatus} from '../prospect-types';
import {
  LinearCopyIcon,
  LinearMailIcon,
  LinearPhoneIcon,
  LinearWhatsAppIcon,
} from '../shared/LinearIcons';
import {Btn} from '../shared/ui';

function enrichmentBadge(status?: LeadEnrichmentStatus): {label: string; tone: 'ok' | 'warn' | 'danger' | 'muted'} {
  if (status === 'enriched') return {label: '已补全联系', tone: 'ok'};
  if (status === 'partial') return {label: '仅官网信息', tone: 'warn'};
  if (status === 'failed') return {label: '读取失败', tone: 'danger'};
  return {label: '待补全', tone: 'muted'};
}

function websiteHref(domain?: string, sourceUrl?: string): string | null {
  if (domain) {
    const clean = domain.trim();
    if (clean) return /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
  }
  if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) return sourceUrl;
  return null;
}

function whatsappHref(wa: string): string | null {
  const digits = wa.replace(/\D/g, '');
  return digits.length >= 7 ? `https://wa.me/${digits}` : null;
}

export function LeadContactCard({
  lead,
  savingNotes,
  onSaveNotes,
}: {
  lead: LeadDossier;
  savingNotes: boolean;
  onSaveNotes: (notes: string) => Promise<void> | void;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState(lead.notes ?? '');

  useEffect(() => {
    setNotesDraft(lead.notes ?? '');
  }, [lead.id, lead.notes]);

  const notesDirty = notesDraft !== (lead.notes ?? '');
  const enrich = enrichmentBadge(lead.enrichmentStatus);
  const siteUrl = websiteHref(lead.domain, lead.sourceUrl);
  const waUrl = lead.whatsapp ? whatsappHref(lead.whatsapp) : null;
  const socials = lead.socialLinks ?? {};
  const socialEntries = [
    socials.linkedin ? {key: 'linkedin', label: 'LinkedIn', url: socials.linkedin} : null,
    socials.facebook ? {key: 'facebook', label: 'Facebook', url: socials.facebook} : null,
    socials.instagram ? {key: 'instagram', label: 'Instagram', url: socials.instagram} : null,
    socials.twitter ? {key: 'twitter', label: 'X / Twitter', url: socials.twitter} : null,
  ].filter((x): x is {key: string; label: string; url: string} => Boolean(x));

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  return (
    <section className="prospecting-cw-contact-section" aria-label="联系与企业档案">
      <div className="prospecting-cw-contact-grid">
        <div className="prospecting-cw-contact-item">
          <span className="prospecting-cw-contact-k">
            <Globe size={13} aria-hidden="true"/>
            官网
          </span>
          <div className="prospecting-cw-contact-v">
            {siteUrl ? (
              <a href={siteUrl} target="_blank" rel="noopener noreferrer" className="prospecting-ext-link">
                {lead.domain || siteUrl}
                <ArrowSquareOut size={12} aria-hidden="true"/>
              </a>
            ) : (
              <span className="prospecting-muted-note">—</span>
            )}
          </div>
        </div>

        <div className="prospecting-cw-contact-item">
          <span className="prospecting-cw-contact-k">
            <LinearMailIcon size={13}/>
            邮箱
          </span>
          <div className="prospecting-cw-contact-v">
            {lead.email ? (
              <>
                <span className="prospecting-mono">{lead.email}</span>
                <button
                  type="button"
                  className="prospecting-cw-copy-btn"
                  aria-label="复制邮箱"
                  onClick={() => void handleCopy('email', lead.email!)}
                >
                  {copiedKey === 'email' ? <Check size={12}/> : <LinearCopyIcon size={12}/>}
                </button>
              </>
            ) : (
              <span className="prospecting-muted-note">—</span>
            )}
          </div>
        </div>

        <div className="prospecting-cw-contact-item">
          <span className="prospecting-cw-contact-k">
            <LinearPhoneIcon size={13}/>
            电话
          </span>
          <div className="prospecting-cw-contact-v">
            {lead.phone ? (
              <>
                <a href={`tel:${lead.phone}`} className="prospecting-mono prospecting-cw-tel-link">
                  {lead.phone}
                </a>
                <button
                  type="button"
                  className="prospecting-cw-copy-btn"
                  aria-label="复制电话"
                  onClick={() => void handleCopy('phone', lead.phone!)}
                >
                  {copiedKey === 'phone' ? <Check size={12}/> : <LinearCopyIcon size={12}/>}
                </button>
              </>
            ) : (
              <span className="prospecting-muted-note">—</span>
            )}
          </div>
        </div>

        <div className="prospecting-cw-contact-item">
          <span className="prospecting-cw-contact-k">
            <LinearWhatsAppIcon size={13}/>
            WhatsApp
          </span>
          <div className="prospecting-cw-contact-v">
            {lead.whatsapp ? (
              <>
                {waUrl ? (
                  <a href={waUrl} target="_blank" rel="noopener noreferrer" className="prospecting-ext-link prospecting-mono">
                    {lead.whatsapp}
                    <ArrowSquareOut size={12} aria-hidden="true"/>
                  </a>
                ) : (
                  <span className="prospecting-mono">{lead.whatsapp}</span>
                )}
                <button
                  type="button"
                  className="prospecting-cw-copy-btn"
                  aria-label="复制 WhatsApp"
                  onClick={() => void handleCopy('whatsapp', lead.whatsapp!)}
                >
                  {copiedKey === 'whatsapp' ? <Check size={12}/> : <LinearCopyIcon size={12}/>}
                </button>
              </>
            ) : (
              <span className="prospecting-muted-note">—</span>
            )}
          </div>
        </div>

        <div className="prospecting-cw-contact-item">
          <span className="prospecting-cw-contact-k">
            <User size={13} aria-hidden="true"/>
            联系人
          </span>
          <div className="prospecting-cw-contact-v">
            <span>{lead.contactPerson || '—'}</span>
          </div>
        </div>

        <div className="prospecting-cw-contact-item">
          <span className="prospecting-cw-contact-k">
            <MapPin size={13} aria-hidden="true"/>
            国家 / 地区
          </span>
          <div className="prospecting-cw-contact-v">
            <span>{lead.country || '—'}</span>
            <span className={`prospecting-chip is-${enrich.tone}`}>{enrich.label}</span>
          </div>
        </div>

        {(socialEntries.length > 0 || lead.sourceUrl) && (
          <div className="prospecting-cw-contact-item is-wide">
            <span className="prospecting-cw-contact-k">
              <LinkSimple size={13} aria-hidden="true"/>
              来源与社媒
            </span>
            <div className="prospecting-cw-contact-v">
              {lead.sourceUrl && (
                <a href={lead.sourceUrl} target="_blank" rel="noopener noreferrer" className="prospecting-ext-link">
                  原始页面
                  <ArrowSquareOut size={12} aria-hidden="true"/>
                </a>
              )}
              {socialEntries.map(item => (
                <a
                  key={item.key}
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="prospecting-ext-link"
                >
                  {item.label}
                  <ArrowSquareOut size={12} aria-hidden="true"/>
                </a>
              ))}
            </div>
          </div>
        )}
      </div>

      {lead.summary && (
        <div className="prospecting-cw-summary-block">
          <span className="prospecting-cw-contact-k">页面摘要</span>
          <p className="prospecting-summary-text">{lead.summary}</p>
        </div>
      )}

      <div className="prospecting-cw-notes-block">
        <div className="prospecting-block-head">
          <span className="prospecting-cw-contact-k">跟进备注</span>
          {notesDirty && (
            <Btn
              quiet
              className="prospecting-sm-btn"
              disabled={savingNotes}
              onClick={() => void onSaveNotes(notesDraft)}
            >
              {savingNotes ? '保存中…' : '保存备注'}
            </Btn>
          )}
        </div>
        <textarea
          aria-label="跟进备注"
          rows={2}
          value={notesDraft}
          disabled={savingNotes}
          onChange={e => setNotesDraft(e.target.value)}
          placeholder="记录客户产品需求、价格意向或联系进展…"
        />
      </div>
    </section>
  );
}
