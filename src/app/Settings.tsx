import {useState} from 'react';
import {Members, useSession} from '../shared/Accounts';
import {CompanySettings} from '../settings/CompanySettings';
import {TemplateSettings} from '../templates/TemplateSettings';
import {TranslationSettings} from '../orders/TranslationPreview';
import {useCompany} from '../shared/current-company';

export default function Settings() {
  const [section, setSection] = useState('companies');
  const {user, openAccess} = useSession();
  const {company} = useCompany();
  if (user.role !== 'admin') return <div className="page settings-page"><h1>设置</h1><TemplateSettings key={company.id}/></div>;
  const sections = [['companies', '公司资料'], ['templates', '模板管理'], ...(openAccess ? [] : [['members', '成员']]), ['translation', '翻译服务']];
  return <div className="page settings-page">
    <div className="page-heading"><h1>设置</h1></div>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="设置分类">
        {sections.map(([id, label]) => <button key={id} aria-pressed={section === id} onClick={() => setSection(id)}>{label}</button>)}
      </nav>
      <div className="settings-section">
        <div hidden={section !== 'companies'}><CompanySettings currentId={company.id}/></div>
        <div hidden={section !== 'templates'}><TemplateSettings key={company.id} onCompanyDetails={() => setSection('companies')}/></div>
        {!openAccess && <div hidden={section !== 'members'}><Members/></div>}
        <div hidden={section !== 'translation'}><TranslationSettings/></div>
      </div>
    </div>
  </div>;
}
