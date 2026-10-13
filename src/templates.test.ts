import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed,createQuote} from './domain.ts';
import {saveTemplateDraft,publishTemplate,disableTemplate,newTemplateDraft} from './templates.ts';
test('editing a published template stores a separate draft and publishing freezes new version',()=>{
 const original=seed();const oldQuote=structuredClone(original.quotes[0]);const draft=structuredClone(original.templates[0]);draft.accent='#123456';draft.layout='standard';draft.layoutOptions={fontSize:'large',margin:'wide',imageSize:'small',columnWidths:{spec:2}};
 const saved=saveTemplateDraft(original,draft);assert.equal(saved.templates[0].accent,original.templates[0].accent);assert.equal(saved.templateDrafts![0].accent,'#123456');
 const result=publishTemplate(saved,draft);assert.equal(result.template.version,2);assert.deepEqual(result.data.quotes[0],oldQuote);assert.equal(result.data.templateVersions!.find(t=>t.id===draft.id&&t.version===1)!.accent,original.templates[0].accent);assert.equal(result.data.templateDrafts!.length,0);
 const q=createQuote(result.template,result.data.company,result.data.quotes);assert.deepEqual(q.template.layoutOptions,draft.layoutOptions);
});
test('disabling templates preserves versions and old quote snapshots',()=>{const d=seed();const old=structuredClone(d.quotes);const disabled=disableTemplate(d,d.templates[0].id);assert.equal(disabled.templates[0].status,'inactive');assert.deepEqual(disabled.quotes,old);assert.ok(disabled.templateVersions!.some(t=>t.id===d.templates[0].id&&t.status==='published'));});
test('standard seed explicitly uses standard layout; existing missing-layout templates stay missing',()=>{const d=seed();assert.equal(d.templates[1].layout,'standard');assert.equal(d.templates[0].layout,undefined);const draft=newTemplateDraft(d,d.templates[0]);assert.equal(draft.layout,undefined);assert.notEqual(draft.id,d.templates[0].id);});
test('field defaults, required status, PDF visibility and ordering propagate without changing money',()=>{const d=seed();const t=structuredClone(d.templates[0]);t.fields=[{id:'a',label:'内部编号',type:'number',value:'42',required:true,showInPdf:false},{id:'b',label:'客户说明',type:'text',value:'默认说明'}];const q=createQuote(publishTemplate(d,t).template,d.company,[]);assert.deepEqual(q.extras.map(f=>[f.label,f.value,f.required,f.showInPdf]),[['内部编号','42',true,false],['客户说明','默认说明',undefined,undefined]]);assert.notEqual(q.extras[0].id,'a');});
