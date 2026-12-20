import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed} from '../seed.fixture.ts';
import {newCompany, saveCompany, upgradeCompanies, upgradeCompanyWorkspace} from '../companies.ts';
import {companyTemplateProblems, companyTemplatesFor, copyCompanyTemplate, defaultCompanyTemplate, newCompanyTemplate, presetCompanyTemplates, renameCompanyTemplate, saveCompanyTemplate, setCompanyTemplateDisabled, setDefaultCompanyTemplate} from '../company-templates.ts';
import {defaultDocumentSettings, emptyContractDefaults} from '../documents.ts';

test('company templates can be copied, renamed, made default, disabled and restored within their company', () => {
  let data = upgradeCompanyWorkspace(seed());
  const owner = data.companies![0].id;
  const [formal, classic] = presetCompanyTemplates();
  assert.deepEqual([formal.id, classic.id], ['preset-formal', 'preset-dongming']);
  assert.deepEqual([formal.layout, classic.layout], ['formal', 'dongming']);
  formal.docs.proforma.title = 'Changed';
  assert.equal(presetCompanyTemplates()[0].docs.proforma.title, '');
  assert.throws(() => saveCompanyTemplate(data, {...classic, companyId: owner}), /只能复制/);
  const copy = copyCompanyTemplate(classic, owner, ' 新模板 ');
  data = saveCompanyTemplate(data, copy);
  assert.deepEqual(companyTemplatesFor(data, 'another'), []);
  assert.equal(companyTemplatesFor(data, owner).length, 2);
  assert.equal(data.companyTemplates!.at(-1)!.name, '新模板');
  const original = defaultCompanyTemplate(data, data.companies![0])!;
  assert.throws(() => setCompanyTemplateDisabled(data, original, true), /先换/);
  data = setDefaultCompanyTemplate(data, owner, copy.id);
  data = renameCompanyTemplate(data, copy, '出单模板');
  assert.equal(data.companyTemplates!.at(-1)!.revision, 2);
  const renamed = data.companyTemplates!.at(-1)!;
  assert.throws(() => saveCompanyTemplate(data, newCompanyTemplate(owner, '出单模板')), /同名/);
  assert.throws(() => setDefaultCompanyTemplate(data, 'another', copy.id), /可用/);
  data = setCompanyTemplateDisabled(data, original, true);
  assert.throws(() => setDefaultCompanyTemplate(data, owner, original.id), /可用/);
  data = setCompanyTemplateDisabled(data, original, false);
  assert.equal(data.companyTemplates!.find(t => t.id === original.id)!.disabled, false);
  assert.deepEqual(companyTemplateProblems({...renamed, language: 'en'}), ['经典双栏版式只有中文和越南文']);
});

test('template upgrade keeps original company data and orders, copies contract defaults, and is idempotent', () => {
  const old = upgradeCompanies(seed());
  const company = old.companies![0];
  Object.assign(company, {layout: 'dongming', accent: '#1E5D57', logo: 'logo', language: 'vi'});
  company.bank.account = 'TEST-ACCOUNT';
  old.documentSettings = {...defaultDocumentSettings(old.company), contract: {...emptyContractDefaults(), prepayment: '30'}};
  const before = structuredClone(old);
  const upgraded = upgradeCompanyWorkspace(old);
  const {banks, defaultTemplateId, ...original} = upgraded.companies![0];
  const [template] = upgraded.companyTemplates!;
  assert.deepEqual(original, company);
  assert.deepEqual(old, before);
  assert.deepEqual(upgraded.quotes, old.quotes);
  assert.equal(banks![0].account, company.bank.account);
  assert.equal(defaultTemplateId, template.id);
  assert.equal(template.bankId, banks![0].id);
  assert.deepEqual(template.contract, old.documentSettings.contract);
  assert.deepEqual([template.layout, template.accent, template.logo, template.language], [company.layout, company.accent, company.logo, company.language]);
  assert.deepEqual({...template.trade, quotationTerms: template.docs.quotation.terms}, company.defaults);
  assert.deepEqual(upgradeCompanyWorkspace(old), upgraded);
  assert.equal(upgradeCompanyWorkspace(upgraded), upgraded);
});

test('saving a new company adds a default copy of the formal preset', () => {
  const data = upgradeCompanyWorkspace(seed());
  data.documentSettings = {...defaultDocumentSettings(data.company), contract: {...emptyContractDefaults(), prepayment: '30'}};
  const profile = {...newCompany(), name: '测试公司'};
  const result = saveCompany(data, profile);
  const template = companyTemplatesFor(result, profile.id)[0];
  assert.equal(result.companies!.find(c => c.id === profile.id)!.defaultTemplateId, template.id);
  const {id, name, companyId, ...settings} = template;
  const {id: _id, name: _name, companyId: _owner, ...formal} = presetCompanyTemplates()[0];
  assert.deepEqual(settings, formal);
  assert.equal(name, '标准');
  assert.equal(companyId, profile.id);
  assert.notEqual(id, _id);
});

test('company bank accounts can be added and disabled without changing a template or legacy details', () => {
  const data = upgradeCompanyWorkspace(seed());
  const initial = data.companies![0];
  const account = {...initial.banks![0], id: 'euro-bank', name: '欧元账户', account: 'EX-EUR'};
  const added = saveCompany(data, {...initial, banks: [...initial.banks!, account]});
  const profile = added.companies![0];
  const disabled = saveCompany(added, {...profile, banks: profile.banks!.map(b => b.id === account.id ? {...b, disabled: true} : b)});
  assert.equal(disabled.companies![0].banks!.find(b => b.id === account.id)?.disabled, true);
  assert.deepEqual(disabled.companies![0].bank, initial.bank);
  assert.deepEqual(disabled.companyTemplates, data.companyTemplates);
});
