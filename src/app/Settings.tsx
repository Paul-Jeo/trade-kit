import {Link, Navigate, useSearchParams} from 'react-router-dom';
import {McpServersSettings} from '../bots/McpServersSettings';
import {ProviderAccountsSettings} from '../bots/ProviderAccountsSettings';
import {CompanySettings} from '../settings/CompanySettings';
import {DesktopSettings} from '../settings/DesktopSettings';
import {InternalChannelsSection} from '../settings/InternalChannelsSection';
import {Members, useSession} from '../shared/Accounts';
import {isDesktopApp} from '../shared/desktop-titlebar';
import {useCompany} from '../shared/current-company';
import {SettingsSectionScope} from '../shared/SettingsFrame';
import {resolveSettingsSection, settingsPath, settingsSections} from './navigation';

export default function Settings() {
  const [searchParams] = useSearchParams();
  const {user, openAccess, standalone} = useSession();
  const {company} = useCompany();

  if (searchParams.get('section') === 'templates') {
    return <Navigate to="/orders/templates" replace/>;
  }

  const isAdmin = user.role === 'admin';
  const allowAi = !openAccess;
  const desktop = isDesktopApp();
  const sections = settingsSections({isAdmin, openAccess, standalone, desktop});
  const section = resolveSettingsSection(searchParams.get('section'), {isAdmin, openAccess, standalone, desktop});
  if (!section) {
    return <Navigate to="/" replace/>;
  }

  return (
    <div className="page settings-page">
      <h1 className="sr-only">设置</h1>
      {sections.length > 1 && (
        <nav className="st-subnav" aria-label="设置分区">
          {sections.map(item => (
            <Link
              key={item.id}
              to={settingsPath(item.id)}
              className={`st-subnav-tab${section === item.id ? ' is-active' : ''}`}
              aria-current={section === item.id ? 'page' : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>
      )}
      <div className="settings-section">
        {isAdmin && (
          <div hidden={section !== 'companies'}>
            <SettingsSectionScope active={section === 'companies'}>
              <CompanySettings currentId={company.id}/>
            </SettingsSectionScope>
          </div>
        )}
        {isAdmin && !openAccess && !standalone && (
          <div hidden={section !== 'members'}>
            <SettingsSectionScope active={section === 'members'}>
              <Members/>
            </SettingsSectionScope>
          </div>
        )}
        {allowAi && (
          <>
            <div hidden={section !== 'ai-accounts'}>
              <SettingsSectionScope active={section === 'ai-accounts'}>
                <ProviderAccountsSettings isAdmin={isAdmin}/>
              </SettingsSectionScope>
            </div>
            <div hidden={section !== 'ai-mcp'}>
              <SettingsSectionScope active={section === 'ai-mcp'}>
                <McpServersSettings/>
              </SettingsSectionScope>
            </div>
            <div hidden={section !== 'internal-channels'}>
              <SettingsSectionScope active={section === 'internal-channels'}>
                <InternalChannelsSection active={section === 'internal-channels'}/>
              </SettingsSectionScope>
            </div>
            {desktop && (
              <div hidden={section !== 'desktop'}>
                <SettingsSectionScope active={section === 'desktop'}>
                  <DesktopSettings/>
                </SettingsSectionScope>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
