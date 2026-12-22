import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { BotCoreGrants } from "../../src/bot-types.ts";
import { languages, newCompany, orderCompanyId, saveCompany, upgradeCompanyWorkspace } from "../../src/companies.ts";
import { newCompanyTemplate, saveCompanyTemplate, setDefaultCompanyTemplate } from "../../src/company-templates.ts";
import { pickIntoOrder } from "../../src/customers.ts";
import { createOrder, orderDocumentTypes, orderProduct } from "../../src/documents.ts";
import { initialWorkspace, type Data, type LibraryProduct } from "../../src/domain.ts";
import { upsert, type GlossaryEntry } from "../../src/glossary.ts";
import { ApiError } from "../api-error.ts";
import { catalogState } from "../crm/sidecar.ts";
import { enqueueOrderTx } from "../pdf-api.ts";
import { createShareTx } from "../share-api.ts";
import { store, workspaceId } from "../store.ts";
import { patchQuote } from "../storage/quotes.ts";
import { checkChangedGlossaryNumbers, validateData } from "../validation.ts";
import type { WriteResult } from "./core.ts";
import { customerIdsTx } from "./crm-tools.ts";
import { bad, conflict, forbidden, missing, type Actor } from "./validation.ts";

type Args = Record<string,unknown>;

function checkVersion(expected: unknown, current: number) {
  if (expected !== undefined && expected !== current)
    throw Object.assign(new ApiError(409,"版本已变化，请刷新后重试"),{versions:{current}});
}

function pick(args: Args, fields: string[]) {
  return Object.fromEntries(fields.filter(k => args[k] !== undefined).map(k => [k,args[k]]));
}

function apply<T>(work: () => T) {
  try { return work(); }
  catch (e) {
    if (e instanceof Error && e.constructor === Error) throw new ApiError(400,e.message);
    throw e;
  }
}

function glossaryScope(ids?: Set<string>) {
  return (e: GlossaryEntry) => e.scope !== "customer" || !ids || ids.has(e.customerId ?? "");
}

export async function workspaceReadTx(c: PoolClient, g: BotCoreGrants, accounts: string[], tool: string, args: Args) {
  if (tool === "vela_crm_list_tags") return (await catalogState(c)).catalog.filter(t =>
    (args.includeDisabled || !t.disabled) && (!args.dimension || args.dimension === t.dimension));
  const { data: saved, revision } = await store.stateTx(c);
  const data = upgradeCompanyWorkspace(saved ?? initialWorkspace());
  const q = String(args.q ?? "").toLowerCase();
  const visible = (v: {disabled:boolean}) => args.includeDisabled || !v.disabled;
  const companies = (data.companies ?? []).filter(v => g.companyIds.includes(v.id) || g.allowAllCompanies && args.includeDisabled);
  const templates = (data.companyTemplates ?? []).filter(v => g.companyIds.includes(v.companyId));
  switch (tool) {
    case "vela_products_list": return (data.productLibrary ?? []).filter(p => visible(p) &&
      [p.name,p.model].join(" ").toLowerCase().includes(q));
    case "vela_product_get": return { ...data.productLibrary?.find(p => p.id === args.productId) ?? missing(), workspaceRevision:revision };
    case "vela_glossary_search":
    case "vela_glossary_list": {
      const allowed = glossaryScope(await customerIdsTx(c,g,accounts));
      const {companyTerms,termNotes} = await scopedTermsTx(c);
      const entries = (data.glossary ?? []).filter(e => allowed(e) && (tool !== "vela_glossary_search" || e.scope !== "customer"))
        .map(e => ({...e,scope:e.scope === "term" ? "general" : e.scope,target:e.customerId ?? e.productId}));
      for (const id of g.companyIds) {
        for (const entry of companyTerms[id] ?? []) entries.push({...entry,scope:"company",target:id});
      }
      return entries.filter(e => (!args.lang || args.lang === e.language) && (!args.scope || args.scope === e.scope) &&
        (!args.target || args.target === e.target) && (e.source+" "+e.text).toLowerCase().includes(q))
        .map(({history:_,...e}) => ({...e,note:termNotes[e.id]}));
    }
    case "vela_companies_list": return companies.filter(visible).map(({id,name,address,language,disabled,defaultTemplateId}) =>
      ({id,name,address,language,disabled,defaultTemplateId}));
    case "vela_company_get": {
      const { logo:_,seal:_seal,...company } = companies.find(v => v.id === args.companyId) ?? missing();
      return {...company,workspaceRevision:revision};
    }
    case "vela_templates_list": return templates.filter(v => visible(v) && (!args.companyId || v.companyId === args.companyId))
      .map(({id,companyId,name,layout,language,disabled,revision}) => ({id,companyId,name,layout,language,disabled,revision}));
    case "vela_template_get": {
      const { logo:_, customTemplate:_custom, ...template } = templates.find(t => t.id === args.templateId) ?? forbidden();
      return {...template,workspaceRevision:revision};
    }
    default: bad();
  }
}

function products(data: Data, args: Args) {
  const list = new Map((data.productLibrary ?? []).map(p => [p.id,p]));
  const ids: string[] = [];
  const now = new Date().toISOString();
  if (args.productId) {
    const id = String(args.productId);
    const p = list.get(id) ?? missing();
    checkVersion(args.expectedVersion,p.version);
    const used = data.quotes.some(q => q.schemes.some(s => s.products.some(v => v.libraryId === id || v.picked?.libraryId === id)));
    if (args.hardDelete && !used) list.delete(id);
    else list.set(id,{...p,disabled:true,version:p.version+1,updated:now});
    ids.push(id);
  } else {
    if (!Array.isArray(args.items)) bad();
    for (const {expectedVersion,params,...fields} of args.items) {
      const id = fields.id ?? randomUUID();
      if (ids.includes(id) || !fields.name.trim()) bad();
      const old = list.get(id);
      checkVersion(expectedVersion,old?.version ?? 0);
      const value: LibraryProduct = { id,model:"",unit:"",price:"",images:[],disabled:false,...old,...fields,
        params:params?.map((row: Args) => ({id:randomUUID(),...row})) ?? old?.params ?? [],
        version:(old?.version ?? 0)+1,updated:now };
      list.set(id,value);
      ids.push(id);
    }
  }
  data.productLibrary = [...list.values()];
  return ids;
}

type CompanyTerms = Record<string,GlossaryEntry[]>;

async function scopedTermsTx(c: PoolClient) {
  const row = (await c.query<{terms:CompanyTerms;notes:Record<string,string>}>(`SELECT
    data#>'{_botPreferences,companyTerms}' AS terms, data#>'{_botPreferences,termNotes}' AS notes
    FROM workspace_state WHERE workspace_id=$1`,[workspaceId])).rows[0];
  return { companyTerms:row?.terms ?? {}, termNotes:row?.notes ?? {} };
}

async function glossaryTx(c: PoolClient, data: Data, g: BotCoreGrants, idsInScope: Set<string> | undefined, args: Args) {
  const allowed = glossaryScope(idsInScope);
  const {companyTerms,termNotes} = await scopedTermsTx(c);
  const ids: string[] = [];
  if (args.entryId) {
    const target = Object.keys(companyTerms).find(id => companyTerms[id].some(e => e.id === args.entryId));
    if (target && !g.companyIds.includes(target)) forbidden();
    const entries = target ? companyTerms[target] : data.glossary;
    const prev = entries?.find(e => e.id === args.entryId) ?? missing();
    if (!allowed(prev)) forbidden();
    if (target) companyTerms[target] = companyTerms[target].filter(e => e.id !== prev.id);
    else data.glossary = data.glossary?.filter(e => e.id !== prev.id);
    delete termNotes[prev.id];
    data.glossaryRevision = (data.glossaryRevision ?? 0)+1;
    ids.push(prev.id);
  } else {
    if (!Array.isArray(args.items)) bad();
    for (const item of args.items) {
      const language = languages.find(l => l === item.lang) ?? bad();
      const company = item.scope === "company" ? String(item.target ?? "") : undefined;
      if (company !== undefined && (!company || !g.companyIds.includes(company))) forbidden();
      const customerId = item.scope === "customer" ? String(item.target ?? "") : undefined;
      if (customerId !== undefined && !data.customers?.some(c => c.id === customerId)) bad();
      const scope = customerId ? "customer" : "term";
      const current = company ? {glossary:companyTerms[company] ?? [],glossaryRevision:data.glossaryRevision} : data;
      const matches = (e: GlossaryEntry) => e.scope === scope && e.customerId === customerId &&
        e.source === item.source && e.language === language;
      const prev = current.glossary?.find(matches);
      if (item.id && prev?.id !== item.id) conflict();
      const result = apply(() => upsert(current,{scope,customerId,language,source:item.source,text:item.targetText,origin:"manual"}));
      const entry = result.glossary?.find(matches) ?? bad();
      if (!allowed(entry)) forbidden();
      ids.push(entry.id);
      if (item.note !== undefined) termNotes[entry.id] = item.note;
      if (company) companyTerms[company] = result.glossary ?? [];
      else data.glossary = result.glossary;
      data.glossaryRevision = result.glossaryRevision;
    }
  }
  // Company terms must never enter the global translation fallback.
  await c.query(`UPDATE workspace_state SET data=coalesce(data,$2::jsonb)||
    jsonb_build_object('_botPreferences',coalesce(data->'_botPreferences','{}')||$3::jsonb) WHERE workspace_id=$1`,
    [workspaceId,initialWorkspace(),{companyTerms,termNotes}]);
  return { data,ids };
}

async function ordersTx(c: PoolClient, a: Actor, data: Data, revision: number, g: BotCoreGrants, allowed: Set<string> | undefined,
  tool: string, args: Args): Promise<WriteResult> {
  const old = data.quotes.find(q => q.docType === "order" && q.id === args.orderId);
  let order;
  if (tool === "vela_order_create") {
    const template = data.templates.find(t => t.status === "published") ?? bad();
    if (!data.companies?.some(v => v.id === args.companyId && !v.disabled)) forbidden();
    order = apply(() => createOrder(template,data,String(args.companyId)));
    if (args.customerId) {
      const customer = data.customers?.find(v => v.id === args.customerId && !v.disabled) ?? forbidden();
      order = pickIntoOrder(order,customer).order;
    }
  } else {
    if (!old || !g.companyIds.includes(orderCompanyId(old))) forbidden();
    checkVersion(args.expectedRevision,old.revision);
    order = structuredClone(old);
  }
  if (allowed && !allowed.has(order.doc?.customerPick?.customerId ?? "")) forbidden();
  const ids = [order.id];
  if (tool === "vela_share_create" || tool === "vela_order_export_pdf") {
    const view = orderDocumentTypes(order).find(t => t === args.docType) ?? bad();
    if (tool === "vela_share_create") return {data:await createShareTx(c,order,view,args),mutatedScopes:["shares"],ids};
    return enqueueOrderTx(c,order,view,args.language,data.companies ?? []);
  }
  if (tool === "vela_order_delete") {
    const linked = await c.query("SELECT id FROM crm_opportunities WHERE workspace_id=$1 AND $2=ANY(linked_order_ids)",[workspaceId,order.id]);
    if (args.dryRun) return {data:{ids,linkedOpportunities:linked.rowCount},status:"preview",mutatedScopes:[]};
    if (linked.rowCount) throw new ApiError(409,"请先解除商机关联");
    data.quotes = data.quotes.filter(q => q.id !== order.id);
  } else {
    if (!order.doc) bad();
    if (old) order.revision++;
    order.updated = new Date().toISOString();
    Object.assign(order,pick(args,["customer","date","currency"]));
    Object.assign(order.doc,pick(args,["stage"]));
    if (typeof args.trade === "string") order.doc.incoterm = args.trade;
    if (args.date) for (const d of Object.values(order.doc.docs ?? {})) d.date = String(args.date);
    const scheme = order.schemes[0];
    Object.assign(scheme,pick(args,["trade","condition","terms","freight","discount"]));
    if (Array.isArray(args.items)) scheme.products = args.items.map(item =>
      ({...orderProduct(),...scheme.products.find(v => v.id === item.id),...item}));
    data.quotes = [order,...data.quotes.filter(q => q.id !== order.id)];
  }
  validateData(data,true,{allowLegacyTermNumbers:true});
  const updated = old && tool === "vela_order_update" ?
    (await patchQuote(store,c,workspaceId,order.id,old.revision,order,a.user.role)).workspaceRevision :
    (await store.saveTx(c,revision,data,a.user.role)).revision;
  const versions = {order:order.revision};
  return {data:{orderId:order.id,revision:order.revision},versions,workspaceRevision:updated,mutatedScopes:["workspace"],ids};
}

export async function workspaceWriteTx(c: PoolClient, a: Actor, g: BotCoreGrants, allowed: Set<string> | undefined, tool: string,
  args: Args): Promise<WriteResult> {
  const state = await store.stateTx(c);
  checkVersion(args.baseRevision,state.revision);
  let data = state.data ?? initialWorkspace();
  if (tool.startsWith("vela_order_") || tool === "vela_share_create") return ordersTx(c,a,data,state.revision,g,allowed,tool,args);
  let ids: string[];
  let patch: Partial<Data>;
  const versions: Record<string,number> = {};
  if (tool.startsWith("vela_products_")) {
    ids = products(data,args);
    patch = {productLibrary:data.productLibrary};
    for (const item of data.productLibrary ?? []) if (ids.includes(item.id)) versions[item.id] = item.version;
  } else if (tool.startsWith("vela_glossary_")) {
    const before = {...data};
    ({data,ids} = await glossaryTx(c,data,g,allowed,args));
    checkChangedGlossaryNumbers(data,before);
    patch = {glossary:data.glossary,glossaryRevision:data.glossaryRevision};
  } else {
    data = upgradeCompanyWorkspace(data);
    if (tool.startsWith("vela_company_")) {
      const id = args.companyId ?? args.id;
      const old = data.companies?.find(v => v.id === id);
      if (id && !g.allowAllCompanies && !g.companyIds.includes(String(id))) forbidden();
      if (!old && (tool === "vela_company_disable" || !g.allowAllCompanies)) forbidden();
      const { baseRevision:_, companyId:_owner, ...fields } = args;
      const company = Object.assign(structuredClone(old ?? newCompany()),fields);
      data = apply(() => saveCompany(data,company));
      ids = [company.id];
    } else {
      const old = data.companyTemplates?.find(t => t.id === args.templateId);
      const template = tool === "vela_template_create" ? newCompanyTemplate(String(args.companyId),String(args.name)) :
        structuredClone(old ?? missing());
      if (!g.companyIds.includes(template.companyId)) forbidden();
      checkVersion(args.expectedRevision,template.revision);
      Object.assign(template,pick(args,["name","layout","language","paper","accent","disabled"]));
      Object.assign(template.trade,pick(args,["incoterm","payment","leadTime"]));
      if (tool === "vela_template_publish") template.disabled = false;
      data = apply(() => saveCompanyTemplate(data,template));
      if (args.setDefault) data = apply(() => setDefaultCompanyTemplate(data,template.companyId,template.id));
      versions.template = data.companyTemplates!.find(t => t.id === template.id)!.revision;
      ids = [template.id];
    }
    patch = {companies:data.companies,companyTemplates:data.companyTemplates};
  }
  validateData(data,true,{allowLegacyTermNumbers:true});
  if (args.dryRun) return { data:{ids},status:"preview",mutatedScopes:[],workspaceRevision:state.revision };
  await c.query(`UPDATE workspace_state SET revision=revision+1,data=coalesce(data,$2::jsonb)||$3::jsonb WHERE workspace_id=$1`,
    [workspaceId,initialWorkspace(),patch]);
  const workspaceRevision = state.revision+1;
  return {data:{ids,workspaceRevision},ids,workspaceRevision,versions,mutatedScopes:["workspace"]};
}
