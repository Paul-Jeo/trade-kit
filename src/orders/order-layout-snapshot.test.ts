// Review fix F1: changing a company's default layout must not change orders already saved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type Data} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {createOrder, defaultDocumentSettings, orderLayoutIn} from '../documents.ts';
import {newCompany, saveCompany, updateCompany} from '../companies.ts';
import {pdfKey, setPdfLayout} from '../shared/pdf-client.ts';
import {buildRenderInput} from '../../server/render-input.ts';

function workspace(): Data {
 const d = seed(); d.documentSettings = defaultDocumentSettings(d.company);
 return saveCompany(d, {...newCompany(), id: 'company-a', name: '虚构机械有限公司', layout: 'formal'});
}
// The preview cache and the server both resolve the layout through orderLayoutIn.
const previewKey = (data: Data, q: ReturnType<typeof createOrder>) => { setPdfLayout(x => orderLayoutIn(data, x) === 'dongming' ? 'dongming' : 'formal'); return pdfKey(q, undefined, 'proforma'); };
const rendered = (data: Data, q: ReturnType<typeof createOrder>) => buildRenderInput(q, orderLayoutIn(data, q), undefined, 'proforma').template.layout;

test('a saved order keeps its layout after the company default changes', () => {
 const data = workspace(); const q = createOrder(data.templates[0], data, 'company-a'); data.quotes.unshift(q);
 assert.equal(q.template.layout, 'formal', 'the layout is copied into the order');
 const before = previewKey(data, q);
 const changed = updateCompany(data, 'company-a', p => { p.layout = 'dongming'; p.accent = '#6B2737'; });
 assert.equal(orderLayoutIn(changed, q), 'formal');
 assert.equal(rendered(changed, q), 'formal');
 assert.equal(previewKey(changed, q), before, 'the preview of the saved order is unchanged');
 assert.equal(q.template.accent, '#194D85', 'the colour stays as saved');
 const next = createOrder(changed.templates[0], changed, 'company-a');
 assert.equal(orderLayoutIn(changed, next), 'dongming', 'new orders use the new default');
 setPdfLayout();
});

test('orders saved before company profiles keep the old workspace layout whatever the profiles say', () => {
 const data = workspace(); data.documentSettings!.layout = 'dongming';
 const old = createOrder(data.templates[0], data, 'dongming'); delete old.companyId; delete old.companyTemplate; old.template.layout = 'formal';
 data.quotes.unshift(old);
 assert.equal(orderLayoutIn(data, old), 'dongming', 'the stored formal value of an old order is not a snapshot');
 const before = previewKey(data, old);
 for (const layout of ['formal', 'dongming'] as const) {
  const changed = updateCompany(data, 'dongming', p => { p.layout = layout; });
  assert.equal(orderLayoutIn(changed, old), 'dongming');
  assert.equal(rendered(changed, old), 'dongming');
  assert.equal(previewKey(changed, old), before);
 }
 delete data.documentSettings!.layout;
 assert.equal(orderLayoutIn(updateCompany(data, 'dongming', p => { p.layout = 'dongming'; }), old), 'formal', 'no old setting means formal');
 setPdfLayout();
});
