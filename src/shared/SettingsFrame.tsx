import {createContext, useContext, type ReactNode} from 'react';
import {LinearGearIcon} from './LinearIcons';
import {ShellRightPanelToggle} from './ShellRightPanelToggle';
import {HelpTip} from './ui';

const SettingsVisibilityContext = createContext<boolean>(true);

export function SettingsSectionScope({active, children}: {active: boolean; children: ReactNode}) {
  return (
    <SettingsVisibilityContext.Provider value={active}>
      {children}
    </SettingsVisibilityContext.Provider>
  );
}

export function SettingsHeader({
  title,
  help,
  icon,
  actions,
}: {
  title: string;
  help?: string;
  icon?: ReactNode;
  actions?: ReactNode;
}) {
  const active = useContext(SettingsVisibilityContext);
  return (
    <header className="st-header">
      <div className="st-header-title">
        {icon ?? <LinearGearIcon size={16} />}
        <h2>
          {title}
          {help && <HelpTip text={help} />}
        </h2>
      </div>
      <div className="st-header-actions">
        {actions}
        {active && <ShellRightPanelToggle placement="header"/>}
      </div>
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
