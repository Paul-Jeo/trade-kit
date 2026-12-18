import type {ReactNode} from 'react';
import {HelpTip} from './ui';

export function SettingsHeader({
  title,
  help,
  actions,
}: {
  title: string;
  help?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="st-header">
      <div className="st-header-title">
        <h2>
          {title}
          {help && <HelpTip text={help} />}
        </h2>
      </div>
      {actions && <div className="st-header-actions">{actions}</div>}
    </header>
  );
}

export function SettingsBand({
  title,
  help,
  action,
  children,
}: {
  title: string;
  help?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="st-band">
      <div className="st-band-aside">
        <div className="st-band-head">
          <h3>
            {title}
            {help && <HelpTip text={help} />}
          </h3>
          {action && <div className="st-band-action">{action}</div>}
        </div>
      </div>
      <div className="st-band-body">{children}</div>
    </section>
  );
}
