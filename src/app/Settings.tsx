import {useSearchParams} from 'react-router-dom';
import {McpServersSettings} from '../bots/McpServersSettings';
import {ProviderAccountsSettings} from '../bots/ProviderAccountsSettings';
import {CompanySettings} from '../settings/CompanySettings';
import {Members, useSession} from '../shared/Accounts';
import {useCompany} from '../shared/current-company';
import {usePresentationMode} from '../shared/presentation-mode';
import {TemplateSettings} from '../templates/TemplateSettings';
import {resolveSettingsSection} from './navigation';

export default function Settings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {user, openAccess} = useSession();
  const {company} = useCompany();
  const {clientMode} = usePresentationMode();

  const isAdmin = user.role === 'admin';
  const allowAi = !openAccess && !clientMode;
  const section = resolveSettingsSection(searchParams.get('section'), {isAdmin, openAccess, clientMode});

  return (
    <div className="page settings-page">
      <h1 className="sr-only">设置</h1>
      <div className="settings-section">
        {isAdmin && (
          <div hidden={section !== 'companies'}>
            <CompanySettings currentId={company.id}/>
          </div>
        )}
        <div hidden={section !== 'templates'}>
          <TemplateSettings
            key={company.id}
            onCompanyDetails={isAdmin ? () => setSearchParams({section: 'companies'}) : undefined}
          />
        </div>
        {isAdmin && !openAccess && (
          <div hidden={section !== 'members'}>
            <Members/>
          </div>
        )}
        {allowAi && (
          <>
            <div hidden={section !== 'ai-accounts'}>
              <ProviderAccountsSettings isAdmin={isAdmin}/>
            </div>
            <div hidden={section !== 'ai-mcp'}>
              <McpServersSettings/>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
