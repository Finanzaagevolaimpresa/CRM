import { resolveRomeDateTime, romeDateTimeInput } from './rome-date-time';

const localMidnight = (date: string) => {
  const result = resolveRomeDateTime(date + 'T00:00');
  if (result.kind !== 'unique') throw new Error('CALENDAR_DATE_INVALID');
  return new Date(result.instants[0]);
};
export function romeClockChangeDay(date: string) {
  const next = new Date(Date.parse(date + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10);
  return localMidnight(next).getTime() - localMidnight(date).getTime() !== 86_400_000;
}
export function timelineMinutes(date: string, startsAt: Date, endsAt: Date | null) {
  const minute = (instant: Date) => {
    const local = romeDateTimeInput(instant);
    return local.slice(0, 10) < date ? 0 : local.slice(0, 10) > date ? 1440
      : Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
  };
  const start = minute(startsAt), end = endsAt ? minute(endsAt) : start;
  // A point/short event still needs a keyboard-accessible label. Its printed
  // time remains authoritative; this minimum is display size, not a duration.
  // Allow the display rectangle to extend below the last tick at midnight;
  // clamping it there would reduce a 23:59 event to an unreadable sliver.
  return { start, end: Math.max(start + 48, end) };
}
export type TimelineSlot = { start: number; end: number };
/** Pack intersecting visible rectangles into separate lanes, including chains
 * of overlaps. Never hide a short event underneath a longer one. */
export function timelineLanes(items: TimelineSlot[]) {
  const result = items.map(() => ({ lane: 0, lanes: 1 }));
  const ordered = items.map((item, index) => ({ ...item, index })).sort((a, b) => a.start - b.start || a.index - b.index);
  let group: typeof ordered = [], groupEnd = -1;
  function finish() {
    const laneEnds: number[] = [];
    for (const row of group) {
      let lane = laneEnds.findIndex(end => end <= row.start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = row.end;
      result[row.index].lane = lane;
    }
    for (const row of group) result[row.index].lanes = laneEnds.length;
    group = [];
  }
  for (const row of ordered) {
    if (row.start >= groupEnd) finish();
    group.push(row); groupEnd = Math.max(groupEnd, row.end);
  }
  finish();
  return result;
}
