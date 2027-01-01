export type ProspectingRouteTab =
  | 'overview'
  | 'leads'
  | 'flow'
  | 'dossier'
  | 'followups'
  | 'research'
  | 'outreach';

const PROSPECTING_TAB_ALIASES: Record<string, ProspectingRouteTab> = {
  overview: 'overview',
  home: 'overview',
  leads: 'leads',
  search: 'leads',
  flow: 'flow',
  auto: 'flow',
  autopilot: 'flow',
  dossier: 'dossier',
  list: 'dossier',
  followups: 'followups',
  follow: 'followups',
  research: 'research',
  outreach: 'outreach',
};

export function resolveProspectingTab(raw: string | null | undefined): ProspectingRouteTab {
  const clean = (raw ?? '').trim().toLowerCase();
  return PROSPECTING_TAB_ALIASES[clean] ?? 'overview';
}

export function resolveProspectingRouteTab(pathname: string, search = ''): ProspectingRouteTab {
  const clean = pathname.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  if (clean.startsWith('/prospecting/')) {
    const segment = clean.slice('/prospecting/'.length).split('/')[0];
    if (segment) return resolveProspectingTab(segment);
  }
  return resolveProspectingTab(new URLSearchParams(search).get('tab'));
}

export function prospectingSubnavPathForTab(tab: ProspectingRouteTab): string | null {
  if (tab === 'overview') return '/prospecting';
  if (tab === 'leads') return '/prospecting/leads';
  if (tab === 'flow') return '/prospecting/flow';
  if (tab === 'dossier') return '/prospecting/list';
  if (tab === 'followups') return '/prospecting/followups';
  return null;
}
