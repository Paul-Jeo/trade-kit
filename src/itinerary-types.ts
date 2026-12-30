export const ITINERARY_VISIT_TYPES = [
  'visit',
  'exhibition',
  'dinner',
  'factory_tour',
  'follow_up',
  'other',
] as const;

export type ItineraryVisitType = (typeof ITINERARY_VISIT_TYPES)[number];

export const ITINERARY_VISIT_TYPE_LABELS: Record<ItineraryVisitType, string> = {
  visit: '客户拜访',
  exhibition: '展会洽谈',
  dinner: '商务宴请',
  factory_tour: '工厂考察',
  follow_up: '二次回访',
  other: '其他安排',
};

export const ITINERARY_STATUSES = [
  'planned',
  'confirmed',
  'completed',
  'cancelled',
] as const;

export type ItineraryStatus = (typeof ITINERARY_STATUSES)[number];

export const ITINERARY_STATUS_LABELS: Record<ItineraryStatus, string> = {
  planned: '待确认',
  confirmed: '已确认',
  completed: '已完成',
  cancelled: '已取消',
};

export interface ItineraryItem {
  id: string;
  workspaceId: string;
  customerId: string | null;
  customerName?: string;
  title: string;
  visitType: ItineraryVisitType;
  status: ItineraryStatus;
  startAt: string;
  endAt: string;
  location: string;
  owner: string;
  attendees: string[];
  objective: string;
  travelNotes: string;
  minutesCount?: number;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ItineraryConflict {
  id: string;
  title: string;
  customerId: string | null;
  customerName?: string;
  owner: string;
  startAt: string;
  endAt: string;
  status: ItineraryStatus;
  location: string;
}

export interface ItineraryWriteInput {
  customerId?: string | null;
  title: string;
  visitType: ItineraryVisitType;
  status?: ItineraryStatus;
  startAt: string;
  endAt: string;
  location?: string;
  owner?: string;
  attendees?: string[];
  objective?: string;
  travelNotes?: string;
}

/** The `updatedAt` an editor loaded. The server refuses (409) to overwrite a newer save. */
export interface ExpectedVersion {
  expectedUpdatedAt?: string;
}

export type ItineraryPatchInput = Partial<ItineraryWriteInput> & ExpectedVersion;

export interface MeetingActionItem {
  id: string;
  text: string;
  owner: string;
  dueDate: string | null;
  done: boolean;
}

export interface MeetingMinute {
  id: string;
  workspaceId: string;
  customerId: string;
  customerName?: string;
  itineraryId: string | null;
  itineraryTitle?: string;
  title: string;
  metAt: string;
  location: string;
  attendees: string[];
  summary: string;
  customerNeeds: string;
  commercialSignals: string;
  actionItems: MeetingActionItem[];
  nextFollowUpAt: string | null;
  syncedCrmEventId: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MeetingMinuteWriteInput {
  customerId: string;
  itineraryId?: string | null;
  title: string;
  metAt: string;
  location?: string;
  attendees?: string[];
  summary?: string;
  customerNeeds?: string;
  commercialSignals?: string;
  actionItems?: MeetingActionItem[];
  nextFollowUpAt?: string | null;
  syncToCrm?: boolean;
}

export type MeetingMinutePatchInput = Partial<Omit<MeetingMinuteWriteInput, 'syncToCrm'>> & ExpectedVersion;

/** Why a minute was saved without the follow-up the editor asked for. */
export type MeetingMinuteSyncSkipped = 'crm_disabled';

export interface MeetingMinuteCreateResult {
  item: MeetingMinute;
  syncedEventId?: string;
  syncSkipped?: MeetingMinuteSyncSkipped;
}

/** Whether an editor still holds the action items it loaded, so it can leave them out of a save. */
export function sameActionItems(
  current: readonly MeetingActionItem[],
  loaded: readonly MeetingActionItem[],
): boolean {
  return JSON.stringify(current) === JSON.stringify(loaded);
}

export function minuteSavedNotice(result: Pick<MeetingMinuteCreateResult, 'syncedEventId' | 'syncSkipped'>): {
  text: string;
  kind: 'success' | 'info';
} {
  if (result.syncSkipped === 'crm_disabled') {
    return { text: '会议纪要已保存；CRM 已停用，没有同步跟进记录', kind: 'info' };
  }
  return {
    text: result.syncedEventId ? '会议纪要已保存并同步回客户跟进' : '会议纪要已保存',
    kind: 'success',
  };
}

export interface ItineraryListFilter {
  from?: string;
  to?: string;
  customerId?: string;
  status?: ItineraryStatus;
  owner?: string;
  visitType?: ItineraryVisitType;
  q?: string;
}

export interface MeetingMinuteListFilter {
  customerId?: string;
  itineraryId?: string;
  from?: string;
  to?: string;
  q?: string;
}

export function isIsoInstant(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

export function isCalendarDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function intervalsOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  const as = Date.parse(aStart);
  const ae = Date.parse(aEnd);
  const bs = Date.parse(bStart);
  const be = Date.parse(bEnd);
  if (!Number.isFinite(as) || !Number.isFinite(ae) || !Number.isFinite(bs) || !Number.isFinite(be)) {
    return false;
  }
  return as < be && ae > bs;
}
