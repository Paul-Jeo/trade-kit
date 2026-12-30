import {
  intervalsOverlap,
  ITINERARY_STATUS_LABELS,
  ITINERARY_VISIT_TYPE_LABELS,
  type ItineraryItem,
  type MeetingMinute,
} from '../itinerary-types.ts';

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function startOfWeekMonday(anchor: Date): Date {
  const copy = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export function shiftDays(date: Date, days: number): Date {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  copy.setDate(copy.getDate() + days);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export interface WeekDayColumn {
  dateKey: string;
  weekdayLabel: string;
  dayNumber: number;
  monthDay: string;
  isToday: boolean;
}

export function buildWeekColumns(weekStart: Date, today: Date = new Date()): WeekDayColumn[] {
  const todayKey = localDateKey(today);
  return WEEKDAY_LABELS.map((weekdayLabel, idx) => {
    const day = shiftDays(weekStart, idx);
    const dateKey = localDateKey(day);
    return {
      dateKey,
      weekdayLabel,
      dayNumber: day.getDate(),
      monthDay: `${day.getMonth() + 1}/${day.getDate()}`,
      isToday: dateKey === todayKey,
    };
  });
}

export function formatWeekRangeLabel(weekStart: Date): string {
  const end = shiftDays(weekStart, 6);
  const sameYear = weekStart.getFullYear() === end.getFullYear();
  const startText = `${weekStart.getFullYear()}年${weekStart.getMonth() + 1}月${weekStart.getDate()}日`;
  const endText = sameYear
    ? `${end.getMonth() + 1}月${end.getDate()}日`
    : `${end.getFullYear()}年${end.getMonth() + 1}月${end.getDate()}日`;
  return `${startText} – ${endText}`;
}

export function toDatetimeLocalValue(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function fromDatetimeLocalValue(localValue: string): string | null {
  if (!localValue) return null;
  const parsed = new Date(localValue);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

export function defaultSlotPair(baseDate?: Date): { startLocal: string; endLocal: string } {
  const now = baseDate ? new Date(baseDate) : new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.max(9, Math.min(18, now.getHours() + 1)), 0, 0, 0);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  return {
    startLocal: toDatetimeLocalValue(start.toISOString()),
    endLocal: toDatetimeLocalValue(end.toISOString()),
  };
}

export function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDateTimeRange(startAt: string, endAt: string): string {
  const s = new Date(startAt);
  const e = new Date(endAt);
  if (!Number.isFinite(s.getTime()) || !Number.isFinite(e.getTime())) return '';
  const startKey = localDateKey(s);
  const endKey = localDateKey(e);
  if (startKey === endKey) {
    return `${startKey} ${formatShortTime(startAt)}–${formatShortTime(endAt)}`;
  }
  return `${startKey} ${formatShortTime(startAt)} – ${endKey} ${formatShortTime(endAt)}`;
}

export function formatDateTimeLabel(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${localDateKey(d)} ${formatShortTime(iso)}`;
}

export function detectLocalOverlapIds(items: readonly ItineraryItem[]): Set<string> {
  const active = items.filter(item => item.status !== 'cancelled' && item.owner.trim() !== '');
  const conflicts = new Set<string>();
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      if (a.owner.trim().toLowerCase() !== b.owner.trim().toLowerCase()) continue;
      if (intervalsOverlap(a.startAt, a.endAt, b.startAt, b.endAt)) {
        conflicts.add(a.id);
        conflicts.add(b.id);
      }
    }
  }
  return conflicts;
}

export function groupItinerariesByDay(
  items: readonly ItineraryItem[],
  columns: readonly WeekDayColumn[],
): Map<string, ItineraryItem[]> {
  const map = new Map<string, ItineraryItem[]>();
  for (const col of columns) map.set(col.dateKey, []);
  for (const item of items) {
    const start = new Date(item.startAt);
    if (!Number.isFinite(start.getTime())) continue;
    const key = localDateKey(start);
    const bucket = map.get(key);
    if (bucket) bucket.push(item);
  }
  for (const list of map.values()) {
    list.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  }
  return map;
}

export function parseAttendeesInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、;\n]+/)) {
    const clean = part.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function formatMinuteMarkdown(minute: MeetingMinute): string {
  const lines: string[] = [
    `# ${minute.title}`,
    '',
    `- **客户**：${minute.customerName || minute.customerId}`,
    `- **时间**：${formatDateTimeLabel(minute.metAt)}`,
  ];
  if (minute.location) lines.push(`- **地点**：${minute.location}`);
  if (minute.attendees.length) lines.push(`- **参与人**：${minute.attendees.join('、')}`);
  if (minute.itineraryTitle) lines.push(`- **关联行程**：${minute.itineraryTitle}`);
  if (minute.nextFollowUpAt) lines.push(`- **下次跟进**：${minute.nextFollowUpAt}`);

  if (minute.summary) {
    lines.push('', '## 会谈摘要', minute.summary);
  }
  if (minute.customerNeeds) {
    lines.push('', '## 客户需求与规格', minute.customerNeeds);
  }
  if (minute.commercialSignals) {
    lines.push('', '## 商务信号', minute.commercialSignals);
  }
  if (minute.actionItems.length) {
    lines.push('', '## 行动项');
    for (const item of minute.actionItems) {
      const box = item.done ? '[x]' : '[ ]';
      const meta = [item.owner, item.dueDate].filter(Boolean).join(' · ');
      lines.push(`- ${box} ${item.text}${meta ? `（${meta}）` : ''}`);
    }
  }
  return lines.join('\n');
}

export function itinerarySummaryLine(item: ItineraryItem): string {
  return `${ITINERARY_VISIT_TYPE_LABELS[item.visitType]} · ${ITINERARY_STATUS_LABELS[item.status]}`;
}

export function formatMonogram(name: string | null | undefined): string {
  const clean = (name ?? '').trim();
  if (!clean) return '—';
  const asciiWords = clean.match(/[A-Za-z0-9]+/g);
  if (asciiWords && asciiWords.length >= 2 && /^[A-Za-z0-9]/.test(clean)) {
    return `${asciiWords[0][0]}${asciiWords[1][0]}`.toUpperCase();
  }
  const chars = Array.from(clean.replace(/\s+/g, ''));
  return chars.slice(0, 2).join('').toUpperCase();
}
