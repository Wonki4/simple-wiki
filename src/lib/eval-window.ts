export type WindowSettings = { windowStart: string; windowEnd: string; weekdays: number[] }; // "HH:MM", 0=일 … 6=토
export type EvalWindow = { start: Date; end: Date; weekday: number }; // weekday: 시작한 날의 요일(기준 시간대)

type CivilDate = { year: number; month: number; day: number };

// "00:00"~"23:59"만. 아니면 null.
export function parseClock(text: string): { hour: number; minute: number } | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

// 순간의 벽시계(기준 시간대)를 UTC인 것처럼 읽은 값. 초 아래는 버린다.
function wallClockAsUtc(ms: number, timeZone: string): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

function offsetAt(ms: number, timeZone: string): number {
  return wallClockAsUtc(ms, timeZone) - Math.floor(ms / 1000) * 1000;
}

// 기준 시간대의 벽시계 시각 → 순간
function zonedInstant(date: CivilDate, hour: number, minute: number, timeZone: string): Date {
  const guess = Date.UTC(date.year, date.month - 1, date.day, hour, minute);
  const first = offsetAt(guess, timeZone);
  let ms = guess - first;
  const second = offsetAt(ms, timeZone);
  if (second !== first) ms = guess - second;
  return new Date(ms);
}

function civilDateOf(now: Date, timeZone: string): CivilDate {
  const wall = new Date(wallClockAsUtc(now.getTime(), timeZone));
  return { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate() };
}

function addDays(date: CivilDate, days: number): CivilDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function weekdayOf(date: CivilDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

// 시작과 끝이 맞는 시각이고 서로 다를 때만 시간대가 있다.
function parseWindow(s: WindowSettings) {
  const start = parseClock(s.windowStart);
  const end = parseClock(s.windowEnd);
  if (!start || !end || s.weekdays.length === 0) return null;
  const startMin = start.hour * 60 + start.minute;
  const endMin = end.hour * 60 + end.minute;
  if (startMin === endMin) return null;
  return { start, end, endsNextDay: endMin < startMin };
}

function windowStartingOn(date: CivilDate, timeZone: string, w: NonNullable<ReturnType<typeof parseWindow>>): EvalWindow {
  const endDate = w.endsNextDay ? addDays(date, 1) : date;
  return {
    start: zonedInstant(date, w.start.hour, w.start.minute, timeZone),
    end: zonedInstant(endDate, w.end.hour, w.end.minute, timeZone),
    weekday: weekdayOf(date),
  };
}

// 지금이 들어 있는 시간대. [start, end)이고, 시작한 날의 요일이 켜져 있어야 한다. 없으면 null.
export function currentWindow(now: Date, timeZone: string, s: WindowSettings): EvalWindow | null {
  const w = parseWindow(s);
  if (!w) return null;
  const today = civilDateOf(now, timeZone);
  for (const back of [0, 1]) {
    const date = addDays(today, -back);
    if (!s.weekdays.includes(weekdayOf(date))) continue;
    const win = windowStartingOn(date, timeZone, w);
    if (win.start.getTime() <= now.getTime() && now.getTime() < win.end.getTime()) return win;
  }
  return null;
}

// 지금보다 뒤에 시작하는 첫 시간대의 시작. 요일이 하나도 없거나 시각이 틀리면 null.
export function nextWindowStart(now: Date, timeZone: string, s: WindowSettings): Date | null {
  const w = parseWindow(s);
  if (!w) return null;
  const today = civilDateOf(now, timeZone);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const date = addDays(today, ahead);
    if (!s.weekdays.includes(weekdayOf(date))) continue;
    const start = zonedInstant(date, w.start.hour, w.start.minute, timeZone);
    if (start.getTime() > now.getTime()) return start;
  }
  return null;
}
