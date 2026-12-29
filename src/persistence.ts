import type { Data } from './domain.ts';
import {encodeBackup, decodeBackup} from './backup-codec.ts';
export const LEGACY_KEY = 'trade-kit-flow-prototype-v1';
export const BACKUP_KEY = 'trade-kit-pending-v1';
export type SyncOutcome = 'synced' | 'dirty_blocked' | 'noop' | 'failed';
export type State = { revision: number; data: Data | null };
export type Backup = State & { data: Data };
export type Phase = 'loading' | 'empty' | 'saved' | 'saving' | 'pending' | 'failed' | 'conflict' | 'load-failed';
export const phaseLabel: Record<Phase, string> = { loading: '读取中…', empty: '尚未开始', saved: '已保存', saving: '保存中…', pending: '等待保存', failed: '保存失败', conflict: '保存已暂停', 'load-failed': '读取失败' };
export function parseData(raw: string): Data {
  const d = JSON.parse(raw);
  const fail = (): never => { throw new Error('草稿结构不完整或字段格式错误，原草稿仍保留'); };
  const object = (v: any) => { if (!v || typeof v !== 'object' || Array.isArray(v)) fail(); return v; };
  const text = (v: any) => { if (typeof v !== 'string') fail(); };
  const array = (v: any): any[] => { if (!Array.isArray(v)) fail(); return v; };
  const ids = (xs: any[]) => { const seen = new Set<string>(); for (const x of xs) { object(x); text(x.id); if (!x.id || seen.has(x.id)) fail(); seen.add(x.id); } };
  const fields = (v: any) => { const xs = array(v); ids(xs); for (const f of xs) { text(f.label); text(f.value); if (!['text','number','date','image','select'].includes(f.type)) fail(); if (f.required !== undefined && typeof f.required !== 'boolean') fail(); if(f.showInPdf!==undefined && typeof f.showInPdf!=='boolean')fail(); if (f.columnKey !== undefined) text(f.columnKey); if(f.options!==undefined){const options=array(f.options);for(const o of options){object(o);text(o.code);text(o.label);}if(new Set(options.map(o=>o.code)).size!==options.length)fail();} } };
  const company = (v: any) => { object(v); for (const k of ['name','address','contact','phone','zalo','email','partner','partnerAddress']) text(v[k]); };
  const template = (v: any) => { object(v); text(v.id); for (const k of ['name','description','accent']) text(v[k]); if (!['draft','published','inactive'].includes(v.status) || !['portrait','landscape'].includes(v.paper) || !Number.isSafeInteger(v.version) || v.version < 0) fail(); fields(v.fields); array(v.sections).forEach(text); };
  object(d); if(d.commonTerms!==undefined){ids(array(d.commonTerms));for(const t of d.commonTerms){text(t.name);text(t.text);}} if (d.version !== 1) fail(); company(d.company); ids(array(d.templates)); d.templates.forEach(template); if(d.templateVersions!==undefined){const versions=array(d.templateVersions);versions.forEach(template);if(new Set(versions.map(t=>`${t.id}:${t.version}`)).size!==versions.length)fail();} if(d.templateDrafts!==undefined){ids(array(d.templateDrafts));d.templateDrafts.forEach(template);} ids(array(d.quotes));
  for (const q of d.quotes) {
    for (const k of ['number','title','date','customer','customerContact','phone','currency','updated']) text(q[k]);
    if (!['order','unit'].includes(q.mode) || !Number.isSafeInteger(q.revision) || q.revision < 1 || !Number.isSafeInteger(q.previewRevision) || q.previewRevision < 0 || typeof q.demo !== 'boolean') fail();
    if(q.sharedTerms!==undefined){ids(array(q.sharedTerms));for(const t of q.sharedTerms)text(t.text);}
    company(q.company); template(q.template); fields(q.extras); ids(array(q.schemes)); if (!q.schemes.length) fail();
    for (const s of q.schemes) {
      if(s.kind!==undefined && s.kind!=='product')fail();
      if(s.image!==undefined)text(s.image);if(s.totalLabel!==undefined)text(s.totalLabel);
      if(s.showQuantityTotal!==undefined && typeof s.showQuantityTotal!=='boolean')fail();
      if(s.aggregateTiers!==undefined && typeof s.aggregateTiers!=='boolean')fail();
      for (const k of ['name','condition','trade','terms','discount']) text(s[k]); fields(s.extras); ids(array(s.products)); ids(array(s.fees));
      for (const fee of s.fees) {text(fee.name);text(fee.amount);}
      if (s.productColumns !== undefined) for (const c of array(s.productColumns)) {object(c);text(c.key);text(c.label);if(c.type !== undefined && !['text','number','date','image','select'].includes(c.type))fail();if(c.options!==undefined){const options=array(c.options);for(const o of options){object(o);text(o.code);text(o.label);}if(new Set(options.map(o=>o.code)).size!==options.length)fail();}}
      for (const p of s.products) { for (const k of ['name','model','spec','quantity','unit','price','image']) text(p[k]); fields(p.extras); }
    }
  }
  return d;
}
const canonical = (x: unknown): string => JSON.stringify(x, (_k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
function importId(value: unknown) {
  const text = canonical(value); let a = 2166136261, b = 2246822519;
  for (let i=0;i<text.length;i++) { a=Math.imul(a^text.charCodeAt(i),16777619); b=Math.imul(b^text.charCodeAt(i),3266489917); }
  return `import-${(a>>>0).toString(16)}-${(b>>>0).toString(16)}`;
}
export function mergeDrafts(remote: Data, local: Data, recovery = false): Data {
  const next = structuredClone(remote);
  const templateBody = (t: Data['templates'][number]) => {const {status:_status,...body}=t;return canonical(body);};
  const versions = new Map<string,Data['templates'][number]>();
  for (const t of [...(remote.templateVersions??[]),...remote.templates.filter(t=>t.status!=='draft'),...remote.quotes.map(q=>q.template)]) versions.set(`${t.id}:${t.version}`,t);
  const knownVersions = new Map(versions);
  const remap = (source: Data['templates'][number]) => {
    const t=structuredClone(source); const prior=knownVersions.get(`${t.id}:${t.version}`);
    if((prior && templateBody(prior)!==templateBody(t)) || (recovery && !prior)) t.id=importId({...t,status:'published'});
    if(t.status!=='draft') versions.set(`${t.id}:${t.version}`,t);
    return t;
  };
  for(const t of [...(local.templateVersions??[]),...local.templates.filter(t=>t.status!=='draft')]) remap(t);
  for(const source of local.templates) {
    const t=remap(source);const existing=next.templates.find(x=>x.id===t.id);
    if(!existing)next.templates.push(t);
    else if(t.status==='draft' && canonical(t)!==canonical(existing)) {
      const copy={...t,id:importId(t)};if(!next.templates.some(x=>x.id===copy.id))next.templates.push(copy);
    }
  }
  for(const original of local.quotes) {
    if(next.quotes.some(x=>x.id===original.id && canonical(x)===canonical(original)))continue;
    const migratedId=importId(original);if(next.quotes.some(x=>x.id===migratedId))continue;
    const copy=structuredClone(original);copy.template=remap(original.template);
    if(recovery || next.quotes.some(x=>x.id===copy.id))copy.id=migratedId;
    next.quotes.push(copy);
  }
  if(remote.templateVersions!==undefined || local.templateVersions!==undefined || [...versions.values()].some(t=>!remote.templates.some(x=>x.id===t.id && x.version===t.version))) next.templateVersions=[...versions.values()].filter(t=>t.status!=='draft');
  if(local.templateDrafts) {
    next.templateDrafts=structuredClone(remote.templateDrafts??[]);
    for(const original of local.templateDrafts) {const t=remap(original);const existing=next.templateDrafts.find(x=>x.id===t.id);if(existing && canonical(existing)!==canonical(t))t.id=importId(t);if(!next.templateDrafts.some(x=>x.id===t.id))next.templateDrafts.push(t);}
  }
  if(local.commonTerms){next.commonTerms=structuredClone(remote.commonTerms??[]);for(const term of local.commonTerms){const prior=next.commonTerms.find(t=>t.id===term.id);if(prior && canonical(prior)===canonical(term))continue;const copy=structuredClone(term);if(prior)copy.id=importId(term);if(!next.commonTerms.some(t=>t.id===copy.id))next.commonTerms.push(copy);}}
  return next;
}
const same = (a:unknown,b:unknown) => canonical(a)===canonical(b);
const config = (d:Data) => {const {quotes:_quotes,...rest}=d;return rest;};
const splitGlossary = ({glossary,glossaryRevision,...rest}:Data) => ({glossary:{glossary,glossaryRevision},rest});
const splitCustomers = ({customers,...rest}:Data) => ({customers:customers??[],rest});
function hasOnlyAppendedCustomers(base:Data,remote:Data):boolean {
  const b=splitCustomers(base),r=splitCustomers(remote);
  if(!same(b.rest,r.rest) || r.customers.length<=b.customers.length) return false;
  return b.customers.every((item,index)=>same(item,r.customers[index]));
}
type DraftSession = {workspaceId?: string; user: {id: string} | null; openAccess?: boolean};
export function draftOwnerKey(session: DraftSession): string {
  const workspaceId = session.workspaceId ?? 'local';
  const memberId = session.user?.id;
  if (typeof workspaceId !== 'string' || !workspaceId.trim() || typeof memberId !== 'string' || !memberId.trim()) return '';
  return JSON.stringify([globalThis.location?.origin ?? 'local', workspaceId, memberId, !!session.openAccess]);
}

export class Persistence {
  state: State = {revision: 0, data: null};
  quotesOnly = false;
  phase: Phase = 'loading'; error = ''; backupError = ''; externalUpdateNotice = ''; dirty = false;
  recoveryBackup: State | null = null;
  recoveryInMemory = false;
  private legacyRaw: string | null = null;
  private legacyStorage?: Pick<Storage, 'getItem' | 'removeItem'> & Partial<Pick<Storage, 'setItem'>>;
  private running: Promise<boolean> | null = null;
  private generation = 0;
  private baseline: State = {revision:0,data:null};
  private loading: Promise<void> | null = null;
  private syncing: Promise<SyncOutcome> | null = null;
  private pendingExternalSync = false;
  private pendingExternalNotifyDirty = false;
  private savingRequestInFlight = false;
  private recovering = false;
  private storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  private changed: () => void;
  private readonly session = new AbortController();
  private pendingFlush?: ReturnType<typeof setTimeout>;
  private pendingBackup?: ReturnType<typeof setTimeout>;
  private backupPending = false;
  private readonly backupKey: string;
  private readonly request: typeof fetch;
  constructor(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, changed: () => void,
    request: typeof fetch = fetch, legacyStorage?: Pick<Storage, 'getItem' | 'removeItem'> & Partial<Pick<Storage, 'setItem'>>,
    ownerKey?: string) {
    this.legacyStorage = legacyStorage;
    this.storage = storage;
    this.changed = changed;
    if (ownerKey === '') throw new Error('请重新登录');
    this.backupKey = ownerKey ? `${BACKUP_KEY}:${ownerKey}` : BACKUP_KEY;
    const {signal} = this.session;
    this.request = async (path, options) => {
      signal.throwIfAborted();
      if (ownerKey && options?.method) {
        const check = await request('/api/session', {signal, cache: 'no-store', redirect: 'error'});
        signal.throwIfAborted();
        if (check.status === 401) this.expire();
        if (!check.ok) throw new Error('暂时无法确认登录状态，请重试');
        const session = await this.read(check);
        if (draftOwnerKey(session) !== ownerKey) this.expire();
      }
      const result = await request(path, ownerKey ? {...options, signal, redirect: 'error'} : options);
      signal.throwIfAborted();
      if (result.status === 401) this.expire();
      return result;
    };
  }
  private async read(response: Response) {
    const value = await response.json();
    this.session.signal.throwIfAborted();
    return value;
  }
  private expire(): never {
    this.endSession();
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('trade-kit-session-expired'));
    throw new Error('请重新登录');
  }
  endSession() {
    if (this.session.signal.aborted) return;
    clearTimeout(this.pendingFlush);
    clearTimeout(this.pendingBackup);
    this.pendingBackup = undefined;
    this.backupForUnload();
    this.backupPending = false;
    this.session.abort();
    this.state = {revision: 0, data: null};
    this.baseline = this.state;
    this.recoveryBackup = null;
    this.legacyRaw = null;
    this.phase = 'loading';
    this.error = this.backupError = this.externalUpdateNotice = '';
    this.dirty = this.pendingExternalSync = this.pendingExternalNotifyDirty = this.recoveryInMemory = false;
  }
  scheduleFlush() {
    if (this.backupKey === BACKUP_KEY || this.phase !== 'pending') return;
    clearTimeout(this.pendingFlush);
    const timer = this.pendingFlush = setTimeout(() => { void this.flush(); }, 350);
    return () => clearTimeout(timer);
  }
  private emit() { if (!this.session.signal.aborted) this.changed(); }
  private clearBackup() {
    clearTimeout(this.pendingBackup);
    this.pendingBackup = undefined;
    this.backupPending = false;
    try {
      this.storage.removeItem(this.backupKey);
      if (this.legacyRaw && this.legacyStorage?.getItem(this.backupKey) === this.legacyRaw) {
        this.legacyStorage.removeItem(this.backupKey);
      }
      this.legacyRaw = null;
    } catch { /* A stale backup triggers safe recovery on reload. */ }
  }
  private scheduleBackup() {
    this.backupPending = true;
    clearTimeout(this.pendingBackup);
    this.pendingBackup = setTimeout(() => {
      this.pendingBackup = undefined;
      if (!this.backupPending || !this.dirty || !this.state.data || this.session.signal.aborted) return;
      const prevError = this.backupError;
      this.backup();
      if (this.backupError !== prevError) this.emit();
    }, 250);
  }
  private backup() {
    clearTimeout(this.pendingBackup);
    this.pendingBackup = undefined;
    this.backupPending = false;
    try { this.storage.setItem(this.backupKey, encodeBackup(this.state)); this.backupError = ''; }
    catch { this.backupError = '浏览器无法保留副本。请下载备份，并保持本页打开。'; }
  }
  backupForUnload() {
    if (!this.dirty || !this.state.data) return;
    clearTimeout(this.pendingBackup);
    this.pendingBackup = undefined;
    let encoded: string | null = null;
    if (this.backupPending) {
      this.backupPending = false;
      try {
        encoded = encodeBackup(this.state);
        this.storage.setItem(this.backupKey, encoded);
        this.backupError = '';
      } catch {
        this.backupError = '浏览器无法保留副本。请下载备份，并保持本页打开。';
      }
    }
    if (!this.legacyStorage?.setItem) return;
    try {
      encoded ??= encodeBackup(this.state);
      this.legacyStorage.setItem(this.backupKey, encoded);
      this.legacyRaw = encoded;
    } catch { /* Quota full: session backup and beforeunload warning remain active. */ }
  }
  load(): Promise<void> {
    if (this.loading) return this.loading;
    this.loading = this.loadOnce().finally(() => {this.loading = null;}); return this.loading;
  }
  private async loadOnce() {
    if (this.running) await this.running;
    this.phase = 'loading'; this.emit();
    try {
      const r = await this.request('/api/state'); if (!r.ok) throw new Error('无法读取已保存的报价，请重试');
      const remote = await this.read(r) as State;
      if (!Number.isInteger(remote.revision) || remote.revision < 0) throw new Error('保存服务返回的数据无法识别');
      if (remote.data) parseData(JSON.stringify(remote.data));
      this.legacyRaw = this.legacyStorage?.getItem(this.backupKey) ?? null;
      const raw = this.storage.getItem(this.backupKey) || this.legacyRaw;
      let pending: Backup | null = null;
      if (raw) { const value = decodeBackup(raw); parseData(JSON.stringify(value.data)); pending = value; }
      if (pending && same(pending.data, remote.data)) {
        pending = null;
        this.clearBackup();
      }
      this.baseline = structuredClone(remote);
      this.state = pending ? {revision: pending.revision, data: pending.data} : remote;
      this.dirty = !!pending; this.generation++;
      this.phase = pending ? pending.revision === remote.revision ? 'pending' : 'conflict' : remote.data ? 'saved' : 'empty';
      this.error = pending && pending.revision !== remote.revision ? '已保存内容有更新。本页已恢复待保存副本，请选择恢复方式。' : '';
      this.externalUpdateNotice = '';
    } catch(e) { if (this.session.signal.aborted) return; this.phase = 'load-failed'; this.error = e instanceof Error ? e.message : '读取失败，请重试'; }
    this.emit();
  }
  edit(data: Data) {
    if (this.phase === 'loading' || this.phase === 'load-failed') return;
    if (same(data, this.state.data)) return;
    this.state = {...this.state, data}; this.generation++; this.dirty = true; this.scheduleBackup();
    if (this.phase !== 'conflict') this.phase = 'pending'; this.emit();
  }
  flush(): Promise<boolean> {
    if (this.running) return this.running;
    if (this.phase === 'conflict' || this.phase === 'loading' || this.phase === 'load-failed') return Promise.resolve(false);
    this.running = this.saveLoop().finally(() => { this.running = null; });
    return this.running;
  }
  private async saveLoop() {
    let glossaryRetried = false;
    let customersRetried = false;
    while (this.dirty && this.state.data) {
      if (this.syncing) await this.syncing;
      if (!this.dirty || !this.state.data) break;
      const version = this.generation; const snapshot = structuredClone(this.state);
      this.phase = 'saving'; this.emit();
      this.savingRequestInFlight = true;
      try {
        const baseline=structuredClone(this.baseline);
        const local=snapshot.data!;
        if (baseline.data && same(local, baseline.data)) { this.dirty=false; this.clearBackup(); break; }
        const patchable=baseline.data && same(config(baseline.data),config(local)) && same(baseline.data.quotes.map(q=>q.id),local.quotes.map(q=>q.id));
        const quote=patchable?local.quotes.find(q=>!same(q,baseline.data!.quotes.find(x=>x.id===q.id))):undefined;
        const previous=quote?baseline.data!.quotes.find(q=>q.id===quote.id)!:undefined;
        const r=await this.request(quote?`/api/quotes/${encodeURIComponent(quote.id)}`:'/api/state',{method:quote?'PATCH':'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(quote?{baseRevision:previous!.revision,quote}:{baseRevision:snapshot.revision,data:local})});
        if(r.status===409){
          if(!quote && !glossaryRetried && await this.rebaseGlossary()) {
            glossaryRetried=true;
            continue;
          }
          if(!quote && !customersRetried && await this.rebaseAppendedCustomers()) {
            customersRetried=true;
            continue;
          }
          this.session.signal.throwIfAborted();
          this.phase='conflict';this.error='其他页面已保存更新。本页内容仍保留，未覆盖已保存内容。';this.backup();this.emit();return false;
        }
        if(!r.ok){let detail='';try{detail=(await this.read(r)).error;}catch{}throw new Error(detail||'无法保存，请检查连接后重试');}
        if(quote) {
          const saved=await this.read(r);if(saved.quote?.id!==quote.id || !Number.isSafeInteger(saved.workspaceRevision))throw new Error('报价保存结果无法确认');
          // PATCH already returns the saved quote. Do not download every quote/image again.
          const nextBase=structuredClone(baseline);
          nextBase.data!.quotes=nextBase.data!.quotes.map(q=>q.id===quote.id?saved.quote:q);
          // If another editor changed the workspace, retain the old global base so a
          // later settings/create/delete PUT cannot overwrite unseen peer changes.
          if(saved.workspaceRevision===baseline.revision+1)nextBase.revision=saved.workspaceRevision;
          this.baseline=nextBase;
          const next=structuredClone(this.state.data!);
          next.quotes=next.quotes.map(q=>q.id===quote.id && same(q,quote)?saved.quote:q);
          this.state={revision:nextBase.revision,data:next};this.dirty=!same(next,nextBase.data);
        } else {
          const result=await this.read(r) as State;if(!Number.isSafeInteger(result.revision)||result.revision<=snapshot.revision||!result.data)throw new Error('保存结果无法确认，请重试');
          this.baseline=structuredClone(result);this.state={revision:result.revision,data:version===this.generation?result.data:this.state.data};this.dirty=version!==this.generation;
        }
        if (this.dirty) this.backup();
        else this.clearBackup();
      } catch(e) { if (this.session.signal.aborted) return false; this.phase = 'failed'; this.error = e instanceof Error ? e.message : '保存失败'; this.backup(); this.emit(); return false; }
      finally { this.savingRequestInFlight = false; }
    }
    if (this.session.signal.aborted) return false;
    this.phase = this.state.data ? 'saved' : 'empty'; this.error = ''; this.backupError = ''; this.externalUpdateNotice = ''; this.emit(); return true;
  }
  private async rebaseGlossary() {
    if(!this.baseline.data || !this.state.data) return false;
    const response=await this.request('/api/state');
    if(!response.ok) return false;
    const remote=await this.read(response) as State;
    if(!remote.data || !Number.isSafeInteger(remote.revision) || remote.revision<=this.baseline.revision) return false;
    const base=splitGlossary(this.baseline.data), latest=splitGlossary(remote.data);
    const local=this.state.data;
    // A background translation may advance the revision while this page is editing.
    if(!same(base.rest,latest.rest) || same(base.glossary,latest.glossary) || !same(base.glossary,splitGlossary(local).glossary)) return false;
    this.baseline=structuredClone(remote);
    this.state={revision:remote.revision,data:{...local,...latest.glossary}};
    this.backup();
    return true;
  }
  private async rebaseAppendedCustomers() {
    if(!this.baseline.data || !this.state.data) return false;
    const response=await this.request('/api/state');
    if(!response.ok) return false;
    const remote=await this.read(response) as State;
    if(!remote.data || !Number.isSafeInteger(remote.revision) || remote.revision<=this.baseline.revision) return false;
    parseData(JSON.stringify(remote.data));
    if(!hasOnlyAppendedCustomers(this.baseline.data,remote.data)) return false;
    if(!same(splitCustomers(this.baseline.data).customers,splitCustomers(this.state.data).customers)) return false;
    this.baseline=structuredClone(remote);
    this.state={revision:remote.revision,data:{...this.state.data,customers:structuredClone(remote.data.customers??[])}};
    this.backup();
    return true;
  }
  dismissExternalUpdateNotice() {
    if (!this.externalUpdateNotice) return;
    this.externalUpdateNotice = '';
    this.emit();
  }
  syncExternalCustomer(): Promise<boolean> {
    return this.runExternalSync(false).then(outcome => outcome === 'synced');
  }
  syncExternalWorkspace(expectedRevision?: number): Promise<SyncOutcome> {
    if (
      typeof expectedRevision === 'number' &&
      Number.isSafeInteger(expectedRevision) &&
      expectedRevision > 0 &&
      expectedRevision <= this.baseline.revision &&
      this.phase !== 'empty'
    ) {
      return Promise.resolve('noop');
    }
    return this.runExternalSync(true);
  }
  async syncAppliedOrder(orderId: string): Promise<SyncOutcome> {
    const outcome = await this.syncExternalWorkspace();
    if (outcome === 'dirty_blocked' || outcome === 'failed') return outcome;
    return this.state.data?.quotes.some(q => q.id === orderId && q.docType === 'order') ? outcome : 'failed';
  }
  private runExternalSync(notifyDirty: boolean): Promise<SyncOutcome> {
    if(this.syncing) {
      this.pendingExternalSync = true;
      if (notifyDirty) this.pendingExternalNotifyDirty = true;
      return this.syncing;
    }
    if(this.running) {
      return this.running.then(() => this.runExternalSync(notifyDirty));
    }
    this.syncing=this.syncExternalLoop(notifyDirty).finally(()=>{
      this.syncing=null;
      this.pendingExternalSync=false;
      this.pendingExternalNotifyDirty=false;
    });
    return this.syncing;
  }
  private canSyncExternal(): boolean {
    return !this.savingRequestInFlight && !this.recovering && this.phase !== 'loading' && this.phase !== 'load-failed' && this.phase !== 'conflict';
  }
  private async syncExternalLoop(initialNotifyDirty: boolean): Promise<SyncOutcome> {
    let outcome: SyncOutcome = 'noop';
    let notifyDirty = initialNotifyDirty;
    do {
      this.pendingExternalSync = false;
      if (this.pendingExternalNotifyDirty) {
        notifyDirty = true;
        this.pendingExternalNotifyDirty = false;
      }
      const stepOutcome = await this.syncExternalStep(notifyDirty);
      if (stepOutcome !== 'noop' || outcome !== 'synced') outcome = stepOutcome;
    } while (this.pendingExternalSync && this.canSyncExternal());
    return outcome;
  }
  private async syncExternalStep(notifyDirty: boolean): Promise<SyncOutcome> {
    try {
      if(this.loading) await this.loading;
      if(!this.canSyncExternal()) return this.dirty ? 'dirty_blocked' : 'failed';
      const r=await this.request('/api/state');
      if(!r.ok) return 'failed';
      const remote=await this.read(r) as State;
      if(!Number.isSafeInteger(remote.revision) || remote.revision < this.baseline.revision) return 'failed';
      if(!remote.data) return remote.data === null && this.phase === 'empty' ? 'noop' : 'failed';
      if(this.phase !== 'empty' && remote.revision === this.baseline.revision) return 'noop';
      parseData(JSON.stringify(remote.data));
      if(!this.canSyncExternal()) return this.dirty ? 'dirty_blocked' : 'failed';
      if(!this.dirty && (this.phase==='saved' || this.phase==='empty')) {
        this.baseline=structuredClone(remote);
        this.state=structuredClone(remote);
        this.phase=remote.data ? 'saved' : 'empty';
        this.externalUpdateNotice='';
        this.generation++;
        this.emit();
        return 'synced';
      }
      if(this.dirty && this.baseline.data && this.state.data && remote.data && hasOnlyAppendedCustomers(this.baseline.data,remote.data) && same(splitCustomers(this.baseline.data).customers,splitCustomers(this.state.data).customers)) {
        this.baseline=structuredClone(remote);
        this.state={revision:remote.revision,data:{...this.state.data,customers:structuredClone(remote.data.customers??[])}};
        this.externalUpdateNotice='';
        this.backup();
        this.emit();
        return 'synced';
      }
      if(this.dirty && notifyDirty) {
        this.externalUpdateNotice='智能体刚更新了数据，保存或刷新后合并';
        this.emit();
        return 'dirty_blocked';
      }
      return 'noop';
    } catch { return 'failed'; }
  }
  async resolveConflict(keepCopies: boolean) {
    if (this.recovering || this.running) return false;
    this.recovering = true;
    try {
      const r = await this.request('/api/state'); if (!r.ok) throw new Error('无法读取最新内容，请重试');
      const remote = await this.read(r) as State; if (remote.data) parseData(JSON.stringify(remote.data));
      if (!Number.isSafeInteger(remote.revision) || remote.revision < 0) throw new Error("无法确认最新保存内容");
      const local = this.state.data;
      // Archive the local copy before any explicit replacement.
      if (local) {
        this.recoveryBackup=structuredClone(this.state);
        try { this.storage.setItem(`${this.backupKey}-recovered`,encodeBackup(this.state)); this.recoveryInMemory=false; }
        catch { this.recoveryInMemory=true; }
      }
      this.clearBackup();
      this.baseline = structuredClone(remote); this.state = remote; this.generation++; this.dirty = false; this.phase = remote.data ? 'saved' : 'empty'; this.error = ''; this.backupError = ''; this.externalUpdateNotice = '';
      if (keepCopies && local) { this.edit(remote.data ? mergeDrafts(remote.data, this.quotesOnly ? {...remote.data,quotes:local.quotes} : local, true) : mergeDrafts({...local,quotes:[],templates:[],templateVersions:[],templateDrafts:[]}, local, true)); return await this.flush(); }
      this.emit(); return true;
    } catch(e) { if (this.session.signal.aborted) return false; this.error = e instanceof Error ? e.message : '恢复失败'; this.emit(); return false; }
    finally { this.recovering = false; }
  }
}

export function parseImportBackup(raw:string):Data {const value=decodeBackup(raw);return parseData(JSON.stringify(value?.version===1?value:value?.data));}
