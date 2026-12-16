import {useSearchParams} from 'react-router-dom';
import {Members, useSession} from '../shared/Accounts';
import {CompanySettings} from '../settings/CompanySettings';
import {TemplateSettings} from '../templates/TemplateSettings';
import {TranslationSettings} from '../orders/TranslationPreview';
import {useCompany} from '../shared/current-company';
import {resolveSettingsSection} from './navigation';

export default function Settings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const {user, openAccess} = useSession();
  const {company} = useCompany();
  const isAdmin = user.role === 'admin';
  const section = resolveSettingsSection(searchParams.get('section'), {isAdmin, openAccess});

  if (!isAdmin) {
    return (
      <div className="page settings-page">
        <div className="page-heading"><h1>设置</h1></div>
        <div className="settings-section">
          <TemplateSettings key={company.id}/>
        </div>
      </div>
    );
  }

  return (
    <div className="page settings-page">
      <div className="page-heading"><h1>设置</h1></div>
      <div className="settings-section">
        <div hidden={section !== 'companies'}><CompanySettings currentId={company.id}/></div>
        <div hidden={section !== 'templates'}>
          <TemplateSettings key={company.id} onCompanyDetails={() => setSearchParams({section: 'companies'})}/>
        </div>
        {!openAccess && <div hidden={section !== 'members'}><Members/></div>}
        <div hidden={section !== 'translation'}><TranslationSettings/></div>
      </div>
    </div>
  );
}
