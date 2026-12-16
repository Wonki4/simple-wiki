const DEFAULT_TIME_ZONE = "Asia/Seoul";

function knownZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

// EVAL_TIME_ZONE. 비었거나 Intl이 모르는 값이면 Asia/Seoul.
export function evalTimeZone(env: Record<string, string | undefined> = process.env): string {
  const name = env.EVAL_TIME_ZONE?.trim();
  return name && knownZone(name) ? name : DEFAULT_TIME_ZONE;
}

// "2026-12-17 00:02"
export function formatEvalTime(date: Date, timeZone: string = evalTimeZone()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

// "45초" · "12분" · "1시간 5분"
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}분`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)}시간` : `${Math.floor(minutes / 60)}시간 ${rest}분`;
}
