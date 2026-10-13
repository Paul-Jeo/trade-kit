import {seed,uid,validOptions, type Data, type Template} from './domain.ts';
const key = (t: Template) => `${t.id}:${t.version}`;
export function publishedVersions(data: Data): Template[] {
  const registry = new Map<string,Template>();
  for (const t of [...data.templates.filter(t=>t.status==='published'), ...(data.templateVersions??[]), ...data.quotes.map(q=>q.template).filter(t=>t.status==='published' || t.status==='inactive')]) if(!registry.has(key(t)))registry.set(key(t),structuredClone(t));
  return [...registry.values()];
}
export function saveTemplateDraft(data: Data, draft: Template): Data {
  const versions=publishedVersions(data);
  return {...data,templateVersions:versions,templateDrafts:[...(data.templateDrafts??[]).filter(t=>t.id!==draft.id),{...structuredClone(draft),status:'draft'}]};
}
export function publishTemplate(data: Data, draft: Template): {data:Data; template:Template} {
  if(!draft.name.trim())throw new Error('请填写模板名称');
  if(draft.fields.some(f=>!f.label.trim()))throw new Error('请填写所有字段名称');
  if(draft.fields.some(f=>f.type==='select' && (!validOptions(f.options) || (f.value && !f.options!.some(o=>o.code===f.value)))))throw new Error('请补齐下拉选项，并核对默认值');
  const versions=publishedVersions(data);const previous=data.templates.find(t=>t.id===draft.id);
  const version=Math.max(0,...versions.filter(t=>t.id===draft.id).map(t=>t.version),previous?.status==='published'?previous.version:0)+1;
  const template={...structuredClone(draft),version,status:'published' as const};
  return {template,data:{...data,templates:[...data.templates.filter(t=>t.id!==draft.id),template],templateVersions:[...versions,template],templateDrafts:(data.templateDrafts??[]).filter(t=>t.id!==draft.id)}};
}
export function disableTemplate(data: Data, id: string): Data {
  return {...data,templateVersions:publishedVersions(data),templates:data.templates.map(t=>t.id===id?{...t,status:'inactive'}:t)};
}
export function newTemplateDraft(data: Data, source?: Template): Template {
  const base=source??data.templates[0]??seed().templates[0];
  return {...structuredClone(base),id:uid(),name:source?`${source.name} · 副本`:'新建报价模板',description:source?source.description:'为你的业务配置字段与版式',version:1,status:'draft',fields:source?source.fields.map(f=>({...structuredClone(f),id:uid()})):[]};
}
