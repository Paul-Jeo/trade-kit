import {Navigate, useSearchParams} from 'react-router-dom';
import {McpServersSettings} from '../bots/McpServersSettings';
import {ProviderAccountsSettings} from '../bots/ProviderAccountsSettings';
import {CompanySettings} from '../settings/CompanySettings';
import {Members, useSession} from '../shared/Accounts';
import {useCompany} from '../shared/current-company';
import {usePresentationMode} from '../shared/presentation-mode';
import {SettingsSectionScope} from '../shared/SettingsFrame';
import {resolveSettingsSection} from './navigation';

export default function Settings() {
  const [searchParams] = useSearchParams();
  const {user, openAccess, standalone} = useSession();
  const {company} = useCompany();
  const {clientMode} = usePresentationMode();

  if (searchParams.get('section') === 'templates') {
    return <Navigate to="/orders/templates" replace/>;
  }

  const isAdmin = user.role === 'admin';
  const allowAi = !openAccess && !clientMode;
  const section = resolveSettingsSection(searchParams.get('section'), {isAdmin, openAccess, clientMode, standalone});
  if (!section) {
    return <Navigate to="/" replace/>;
  }

  return (
    <div className="page settings-page">
      <h1 className="sr-only">设置</h1>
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
          </>
        )}
      </div>
    </div>
  );
}
