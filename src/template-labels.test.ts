import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newCompanyTemplate} from './company-templates.ts';
import {customTemplateLabels, pendingTemplateLabels, translateMissingTemplateLabels} from './templates/labels.ts';

test('only custom template names without a translation are sent and manual translations survive', async t => {
  const template = newCompanyTemplate('example');
  template.docs.proforma.title = '付款清单';
  template.docs.proforma.columns.find(c => c.key === 'spec')!.label = '参数';
  template.docs.quotation.columns.find(c => c.key === 'spec')!.label = '参数';
  template.labels['参数'] = {en: {text: 'Technical data', manual: true}};
  assert.deepEqual(customTemplateLabels(template), ['参数', '付款清单']);
  assert.deepEqual(pendingTemplateLabels(template, 'en'), ['付款清单']);
  const send = t.mock.method(globalThis, 'fetch', async (_path: string, request: RequestInit) => {
    const {texts, language} = JSON.parse(request.body as string);
    if (language === 'en') assert.deepEqual(texts, ['付款清单']);
    if (language === 'es') return Response.json({error: '今天的翻译次数用完了。'}, {status: 429});
    return Response.json({items: [...texts.map((text: string) => ({text, translation: 'List'})),
      {text: '参数', translation: 'Parameters'}]});
  });
  const {labels, message} = await translateMissingTemplateLabels(template);
  assert.deepEqual(labels['参数'].en, {text: 'Technical data', manual: true});
  assert.deepEqual(labels['付款清单'].en, {text: 'List', manual: false});
  assert.equal(labels['付款清单'].es, undefined);
  assert.match(message, /次数用完/);
  assert.equal(send.mock.callCount(), 3);
});
