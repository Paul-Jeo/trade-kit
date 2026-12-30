import { randomUUID } from 'node:crypto';
import { cleanPublicText, isProspectSource, mapsSearch, officialMapsUrl, publicWebUrl, rankProspects, reconcile, regionMetrics, researchInput } from '../../src/prospect-rules.ts';
import type { ContactEvent, HsCandidate, MapsReview, MarketResearchReport, ProspectCandidate, ProspectMailbox, ProspectQuery, ResearchInput } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { analyzeMarket, findCandidatesWithMeta, resolveConfiguredModel, safeCandidate, type Completion, type DraftContext, type DraftText } from './agent.ts';
import { configuredSearchProviderName, publicSearchWithMeta, type PublicSearchMetaResult } from './public-web.ts';
import { productHeadings, saveResearch, writeBatch } from './store.ts';

export type ResearchResult = Pick<MarketResearchReport,'hsCandidates' | 'sources' | 'summary' | 'status' | 'regionMetrics'>;
export interface ProspectMailReceipt {
  providerMessageId: string;
  providerThreadId: string | null;
  senderEmail: string;
  mailChannel: string;
  sentAt?: string;
}
// Only an explicit rejection before acceptance can release a send attempt for a fresh retry.
export class ProspectMailRejected extends Error {}
export interface ProspectMailSender {
  send(input: {to:string; recipientName:string; subject:string; body:string; senderEmail?:string; mailChannel?:string;
    idempotencyKey:string}, memberId:string): Promise<ProspectMailReceipt>;
  // A missing receipt cannot prove that the original delivery failed.
  lookup?(idempotencyKey:string, memberId:string): Promise<ProspectMailReceipt | null>;
}
export interface ProspectMailReplySyncer {
  fetchEvents(input: {trackedThreads:string[]; trackedEmails:string[]; since?:string; mailChannel?:string},
    memberId:string): Promise<Array<{leadId?:string; draftId?:string; contactEmail:string; eventKind:ContactEvent;
      providerMessageId?:string; providerThreadId?:string; occurredAt:string; note?:string}>>;
}
export interface Providers {
  complete?: Completion;
  draft?: (input: DraftContext, memberId:string) => Promise<DraftText>;
  research?: (input: ResearchInput, memberId:string) => Promise<ResearchResult>;
  publicWeb?: (query: ProspectQuery) => Promise<ProspectCandidate[]>;
  optionalApi?: (query: ProspectQuery) => Promise<ProspectCandidate[] | 'quota_exceeded'>;
  workflow?: (query: ProspectQuery, memberId:string) => Promise<ProspectCandidate[]>;
  mailbox?: ProspectMailbox;
  mailSender?: ProspectMailSender;
  mailSync?: ProspectMailReplySyncer;
}

// HS 2022 headings are alternatives to check against specifications, not customs rulings.
const headings: [RegExp, string, string, string][] = [
  [/光伏|太阳能板|solar panel/i,'854143 已组装光伏组件','854142 未组装光伏电池','安装商、组件分销商'],
  [/玻璃瓶|glass bottle/i,'701090 玻璃包装容器','701020 玻璃塞及盖','食品与日化包装采购商'],
  [/浮法玻璃|float glass/i,'700529 其他无夹丝浮法玻璃','700521 着色或吸收层浮法玻璃','建材经销商、玻璃深加工厂'],
  [/蒸汽发生器|steam generator/i,'840219 其他蒸汽锅炉','840212 小型水管锅炉','工业设备集成商'],
  [/灯具|led|照明/i,'940511 专用 LED 顶灯或壁灯','940542 其他专用 LED 电灯具','工程照明经销商'],
  [/咖啡|coffee/i,'090111 未焙炒未脱咖啡碱咖啡','090121 已焙炒未脱咖啡碱咖啡','烘焙厂、食品进口商'],
  [/T恤|t-shirt/i,'610910 棉制针织 T 恤','610990 其他材料针织 T 恤','服装批发商'],
  [/自行车|bicycle/i,'871200 非机动自行车','871160 电动自行车等','两轮车经销商'],
  [/椅|chair/i,'940161 带软垫木框座椅','940171 带软垫金属框座椅','家具进口商'],
  [/水泵|pump/i,'841370 其他离心泵','841350 往复式排液泵','机电设备经销商'],
  [/鞋|footwear|shoes/i,'640399 其他皮面鞋','640419 其他纺织面鞋','鞋类批发商'],
  [/电池|battery/i,'850760 锂离子蓄电池','850720 其他铅酸蓄电池','储能系统集成商'],
  [/茶叶|绿茶|green tea/i,'090210 小包装绿茶','090220 其他绿茶','茶叶进口商'],
  [/阀门|valve/i,'848180 其他阀门','848130 止回阀','工业管道设备分销商'],
];

function offlineResearch(input: ResearchInput): ResearchResult {
  const row = headings.find(([pattern]) => pattern.test(input.productName));
  const hsCandidates: HsCandidate[] = row ? [row[1],row[2]].map(s => ({code:s.slice(0,6),label:s.slice(7)})) : [];
  const channel = input.customerProfile || row?.[3] || '当地进口商与经销商';
  return { hsCandidates, status:'needs_review',
    summary: `${input.productName} · 建议先核对${input.region || '目标市场'}的${channel}。${row ? '按产品规格核对候选编码。' : '暂无匹配编码，请按材质和用途查证。'}离线初筛，尚未核实进口规模或需求。`,
    sources: row ? [{url:'https://www.wcoomd.org/en/topics/nomenclature/instrument-and-tools/hs-nomenclature-2022-edition.aspx',
      lineRef:'HS 2022',excerpt: row[1] + ' / ' + row[2]}] : [] };
}

export function validate<T>(fn: () => T): T {
  try { return fn(); }
  catch (error) { throw new ApiError(400,error instanceof Error ? error.message : '请检查输入内容'); }
}

export async function research(member: string, raw: ResearchInput, providers: Providers = {}) {
  const input = validate(() => researchInput(raw));
  const model = providers.complete ?? (await resolveConfiguredModel());
  const result = providers.research ? await providers.research(input,member) :
    model ? await analyzeMarket(input,model,providers.publicWeb) : offlineResearch(input);
  const catalog = await productHeadings(input.productName);
  const headings = [...catalog,...result.hsCandidates].filter(({code},i,rows) => rows.findIndex(h => h.code === code) === i);
  const now = new Date().toISOString();
  const selectedHsCode = headings[0]?.code ?? null;
  const content = validate(() => ({
    regionMetrics:result.regionMetrics === undefined ? input.regionMetrics ?? [] : regionMetrics(result.regionMetrics),
    summary: cleanPublicText(result.summary), status: result.status === 'ready' && selectedHsCode && result.sources.length
      ? 'ready' as const : 'needs_review' as const,
    hsCandidates: headings.map(({code,label}) => {
      if (typeof code !== 'string' || !/^\d{4,10}$/.test(code)) throw new Error('来源中的 HS 编码无效');
      return {code,label:cleanPublicText(label)};
    }),
    sources: result.sources.map(s => ({url:publicWebUrl(s.url).href,excerpt:cleanPublicText(s.excerpt),lineRef:cleanPublicText(s.lineRef)})),
  }));
  return saveResearch(member,{...input,...content,id: randomUUID(),selectedHsCode,hsVersion:1,
    hsHistory:selectedHsCode ? [{code:selectedHsCode,version:1,changedAt:now}] : [],stale:false,staleReason:null,
    createdAt:now,updatedAt:now});
}

export async function prospect(member: string, input: ProspectQuery, providers: Providers = {}) {
  const {query,sourceMode,urls} = input;
  if (typeof query !== 'string' || !query.trim() || query.length > 200 || /[\0\ud800-\udfff]/u.test(query)
    || !isProspectSource(sourceMode)
    || (urls !== undefined && (!Array.isArray(urls) || urls.length > 12 || sourceMode === 'controlled_maps' ||
      sourceMode === 'google_maps' || urls.some(u => typeof u !== 'string' || u.length > 2048 || /[\0\ud800-\udfff]/u.test(u)))))
    throw new ApiError(400,'请检查找客条件和来源链接');
  input = {query:query.trim(),sourceMode,urls};
  let effectiveSource = input.sourceMode;
  let fallbackReason: string | null = null;
  let searchProvider: string | null = null;
  let searchDegraded = false;
  let items: ProspectCandidate[] = [];
  const applySearchMeta = (res: PublicSearchMetaResult) => {
    items = res.hits;
    searchProvider = res.searchProvider;
    if (res.searchDegraded) {
      searchDegraded = true;
      if (res.degradedReason) {
        fallbackReason = fallbackReason ? `${fallbackReason}；${res.degradedReason}` : res.degradedReason;
      }
    }
  };
  if (input.sourceMode === 'optional_api') {
    const result = await providers.optionalApi?.(input).catch(error => {
      if (error?.status === 429 || error?.statusCode === 429) return 'quota_exceeded';
      throw error;
    });
    if (Array.isArray(result)) {
      items = result;
      searchProvider = 'optional_api';
    } else {
      effectiveSource = 'public_web';
      fallbackReason = result === 'quota_exceeded' ? '专用服务配额已用完，改用公开网页' : '未配置专用服务，改用公开网页';
    }
  }
  if (effectiveSource === 'public_web') {
    if (providers.publicWeb) {
      items = await providers.publicWeb({...input,sourceMode:effectiveSource});
      searchProvider = input.urls?.length ? 'direct_url' : 'public_web';
    } else {
      applySearchMeta(await publicSearchWithMeta({...input,sourceMode:effectiveSource}));
    }
  } else if (effectiveSource === 'controlled_maps') {
    searchProvider = 'manual_maps';
  } else if (effectiveSource !== 'optional_api') {
    if (providers.workflow) {
      items = await providers.workflow(input,member);
      searchProvider = effectiveSource === 'manual_import' ? 'direct_url'
        : effectiveSource === 'google_maps' ? 'bing_rss'
        : configuredSearchProviderName();
    } else {
      applySearchMeta(await findCandidatesWithMeta(input,providers));
    }
  }
  const candidates = items.map(item => safeCandidate(item,effectiveSource === 'google_maps'));
  return writeBatch(member,{id:randomUUID(),query:input.query,sourceMode:input.sourceMode,effectiveSource,fallbackReason,
    searchProvider,searchDegraded,mapsUrl:effectiveSource === 'controlled_maps' ? mapsSearch(input.query) : null,
    counts:reconcile(0,[]),rawHitCount:0,createdAt:new Date().toISOString()},
    {kind:'add',items:input.urls?.length ? candidates : rankProspects(input.query,candidates)});
}

export function reviewMaps(member: string, batch: string, data: Record<string, unknown>, hitId?: string) {
  const {url,result,note} = data;
  if (typeof url !== 'string' || !officialMapsUrl(url) || (result !== 'verified' && result !== 'mismatch' && result !== 'uncertain')
    || typeof note !== 'string' || !note.trim() || note.length > 800) throw new ApiError(400,'请核对地图链接、核对结论与备注');
  const review: MapsReview = {url,result,note:validate(() => cleanPublicText(note)),
    memberId:member,reviewedAt:new Date().toISOString()};
  if (hitId) return writeBatch(member,batch,{kind:'maps',hitId,review});
  function value(key: string) {
    const text = data[key] ?? '';
    if (typeof text !== 'string' || text.length > 160) throw new ApiError(400,'请检查企业资料');
    return validate(() => cleanPublicText(text));
  }
  const companyName = value('companyName');
  if (!companyName) throw new ApiError(400,'请填写企业名称');
  return writeBatch(member,batch,{kind:'add',review,items:[{companyName,domain:value('domain'),email:value('email'),
    country:value('country'),url,excerpt:review.note,lineRef:'人工核对',exclusionReason:result === 'mismatch' ? review.note : undefined,
    reviewReason:result === 'uncertain' ? review.note : undefined}]});
}
