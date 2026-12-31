import {useEffect, useState, type CSSProperties} from 'react';
import {Printer} from '@phosphor-icons/react';
import type {PublicOrderShare} from '../share-view';

export function PublicSharePage({token}: {token: string}) {
  const [share, setShare] = useState<PublicOrderShare | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    fetch(`/api/share/${encodeURIComponent(token)}`)
      .then(async res => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || '链接已失效或不存在');
        return body.share as PublicOrderShare;
      })
      .then(data => {
        if (active) {
          setShare(data);
          setLoading(false);
        }
      })
      .catch(e => {
        if (active) {
          setError(e instanceof Error ? e.message : '暂时无法加载这份报价单');
          setLoading(false);
        }
      });
    return () => { active = false; };
  }, [token]);

  if (loading) {
    return (
      <main className="share-screen">
        <div className="share-state-box">正在加载报价单…</div>
      </main>
    );
  }

  if (error || !share) {
    return (
      <main className="share-screen">
        <div className="share-state-box">
          <h1>无法打开这份单据</h1>
          <p>{error || '链接可能已失效，请联系您的业务对接人重新获取。'}</p>
        </div>
      </main>
    );
  }

  const showQuantity = share.showQuantity !== false;
  const showPrice = share.showUnitPrice !== false;
  const showAmount = share.showAmount !== false;
  const theme = share.theme;
  const layout = theme?.layout ?? 'standard';
  const density = theme?.density ?? 'standard';
  const accent = theme?.accent && /^#[0-9a-f]{6}$/i.test(theme.accent) ? theme.accent : undefined;
  const paperStyle = accent ? ({'--share-accent': accent} as CSSProperties) : undefined;

  return (
    <main className="share-screen">
      <header className="share-topbar">
        <div className="share-topbar-meta">
          <strong>{share.seller.nameEn || share.seller.name}</strong>
          <span>{share.docTitleEn} · {share.number}</span>
        </div>
        <button type="button" className="btn primary" onClick={() => window.print()}>
          <Printer size={16} aria-hidden />打印 / 另存为 PDF
        </button>
      </header>

      <article
        className={`share-paper share-layout-${layout} share-density-${density}`}
        style={paperStyle}
      >
        <div className="share-paper-head">
          <div className="share-brand-block">
            {share.logo && theme?.showLogo !== false && (
              <img src={share.logo} alt="" className="share-logo" />
            )}
            <div>
              <h1>{share.seller.nameEn || share.seller.name}</h1>
              {share.seller.name && share.seller.nameEn && <div className="share-seller-zh">{share.seller.name}</div>}
              <p className="share-seller-sub">{share.seller.addressEn || share.seller.address}</p>
              <p className="share-seller-sub">
                {[share.seller.contact, share.seller.phone, share.seller.email, share.seller.whatsapp ? `WhatsApp: ${share.seller.whatsapp}` : ''].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>
          <div className="share-doc-meta">
            <div className="share-doc-title">{share.docTitleEn}</div>
            <div className="share-doc-no">{share.number}</div>
            <div className="share-doc-date">Date: {share.date || '—'}</div>
            {share.validUntil && <div className="share-doc-date">Valid Until: {share.validUntil}</div>}
          </div>
        </div>

        <div className="share-body">
          <div className="share-party-grid">
            <div>
              <div className="share-label">TO / BUYER</div>
              <strong>{share.buyer.name || '—'}</strong>
              {share.buyer.address && <p>{share.buyer.address}</p>}
              {(share.buyer.contact || share.buyer.phone) && (
                <p>{[share.buyer.contact, share.buyer.phone].filter(Boolean).join(' · ')}</p>
              )}
            </div>
            {(share.incoterm || share.payment || share.leadTime) && (
              <div>
                <div className="share-label">TRADE TERMS</div>
                {share.incoterm && <p>Incoterm: {share.incoterm}</p>}
                {share.payment && <p>Payment: {share.payment}</p>}
                {share.leadTime && <p>Lead Time: {share.leadTime}</p>}
              </div>
            )}
          </div>

          <div className="share-content-main">
            <div className="share-table-wrap">
              <table className="share-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Description & Specification</th>
                    {showQuantity && <th className="ov-num">Qty</th>}
                    {showPrice && <th className="ov-num">Unit Price ({share.currency})</th>}
                    {showAmount && <th className="ov-num">Amount ({share.currency})</th>}
                  </tr>
                </thead>
                <tbody>
                  {share.lines.map(l => (
                    <tr key={l.index}>
                      <td className="crm-mono">{String(l.index).padStart(2, '0')}</td>
                      <td>
                        <strong>{l.name || '—'}</strong>
                        {(l.model || l.spec) && (
                          <div className="share-line-sub">{[l.model, l.spec].filter(Boolean).join(' · ')}</div>
                        )}
                      </td>
                      {showQuantity && <td className="ov-num">{[l.quantity, l.unit].filter(Boolean).join(' ') || '—'}</td>}
                      {showPrice && <td className="ov-num">{l.unitPrice || '—'}</td>}
                      {showAmount && <td className="ov-num"><strong>{l.amount || '—'}</strong></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {!share.hideTotal && share.fees.length > 0 && (
              <div className="share-extras">
                {share.fees.map((f, i) => (
                  <div className="share-extra-row" key={i}>
                    <span>{f.name}</span>
                    <span className="ov-num">
                      {f.amount.startsWith('-') ? `-${share.currency} ${f.amount.slice(1)}` : `${share.currency} ${f.amount}`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {!share.hideTotal && share.total && (
              <div className="share-total-bar">
                <span>TOTAL AMOUNT</span>
                <strong>{share.total}</strong>
              </div>
            )}

            {share.declaration && (
              <section className="share-declaration">
                <div className="share-label">DECLARATION</div>
                <p>{share.declaration}</p>
              </section>
            )}

            {share.terms.length > 0 && (
              <section className="share-terms">
                <h2>Terms & Conditions</h2>
                <ol>
                  {share.terms.map((t, i) => (
                    <li key={i} className={share.termImportant?.[i] ? 'share-term-important' : undefined}>{t}</li>
                  ))}
                </ol>
              </section>
            )}

            {share.bank && (
              <section className="share-bank">
                <h2>Bank Details</h2>
                <div className="share-bank-grid">
                  {share.bank.beneficiary && <div><span className="share-label">BENEFICIARY</span><p>{share.bank.beneficiary}</p></div>}
                  {share.bank.account && <div><span className="share-label">ACCOUNT NO.</span><p className="crm-mono">{share.bank.account}</p></div>}
                  {share.bank.bank && <div><span className="share-label">BANK NAME</span><p>{share.bank.bank}</p></div>}
                  {share.bank.swift && <div><span className="share-label">SWIFT</span><p className="crm-mono">{share.bank.swift}</p></div>}
                  {share.bank.bankAddress && <div className="share-bank-wide"><span className="share-label">BANK ADDRESS</span><p>{share.bank.bankAddress}</p></div>}
                  {share.bank.beneficiaryAddress && <div className="share-bank-wide"><span className="share-label">BENEFICIARY ADDRESS</span><p>{share.bank.beneficiaryAddress}</p></div>}
                </div>
              </section>
            )}
          </div>
        </div>
      </article>
    </main>
  );
}
