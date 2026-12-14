import type {CrmStage, CrmTier} from '../domain.ts';

export type PastelTone = 'sky' | 'indigo' | 'amber' | 'orange' | 'rose' | 'emerald' | 'violet' | 'teal' | 'slate';

export const TONE_HEX: Record<PastelTone, string> = {
  sky: '#0284c7',
  indigo: '#4f46e5',
  amber: '#d97706',
  orange: '#ea580c',
  rose: '#e11d48',
  emerald: '#059669',
  violet: '#7c3aed',
  teal: '#0d9488',
  slate: '#64748b',
};

export const STAGE_TONE: Record<CrmStage, PastelTone> = {
  '① 新线索/未破冰': 'sky',
  '② 需求摸底': 'indigo',
  '③ 已报价/方案': 'amber',
  '④ 议价/核运费': 'orange',
  '⑤ 逼单待定金': 'rose',
  '⑥ 已成交': 'emerald',
  '⑦ 沉默待激活': 'slate',
};

export const TIER_TONE: Record<CrmTier, PastelTone> = {
  A: 'amber',
  B: 'sky',
  C: 'emerald',
  D: 'slate',
};

const FALLBACK_TONES: readonly PastelTone[] = ['sky', 'indigo', 'emerald', 'amber', 'violet', 'teal', 'orange', 'rose'];

export function stageTone(stage?: CrmStage): PastelTone {
  return stage && STAGE_TONE[stage] ? STAGE_TONE[stage] : 'sky';
}

export function tierTone(tier?: CrmTier): PastelTone {
  return tier && TIER_TONE[tier] ? TIER_TONE[tier] : 'sky';
}

export function brandTone(brand: string): PastelTone {
  const b = brand.trim().toLowerCase();
  if (!b || /其他|无偏好/.test(b)) return 'slate';
  if (/天合|trina/.test(b)) return 'sky';
  if (/晶科|jinko/.test(b)) return 'indigo';
  if (/晶澳|ja\b/.test(b)) return 'emerald';
  if (/隆基|longi/.test(b)) return 'amber';
  if (/阿特斯|canadian/.test(b)) return 'violet';
  if (/通威|tongwei/.test(b)) return 'rose';
  if (/古瑞瓦特|growatt|锦浪|solis|固德威|阳光/.test(b)) return 'teal';
  if (/中环|tcl|高景|爱旭|海辰/.test(b)) return 'orange';
  let hash = 0;
  for (let i = 0; i < b.length; i++) hash = (hash * 31 + b.charCodeAt(i)) >>> 0;
  return FALLBACK_TONES[hash % FALLBACK_TONES.length];
}

export function volumeTone(volume?: string): PastelTone {
  const v = (volume ?? '').trim();
  if (!v || v === '未分级' || v === '未填') return 'slate';
  if (/100\s*[-–~]\s*450|中单/.test(v)) return 'sky';
  if (/≥\s*450|450\+|整柜|大单|mw/i.test(v)) return 'emerald';
  if (/<100|小单/.test(v)) return 'amber';
  return 'violet';
}

export function splitBrands(raw?: string): string[] {
  return String(raw ?? '')
    .split(/[,，、]/)
    .map(s => s.trim())
    .filter(Boolean);
}
