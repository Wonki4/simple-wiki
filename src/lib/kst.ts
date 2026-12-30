const KST = 9 * 60 * 60 * 1000;

// "2026-12-28 18:48"
export function formatKstTime(date: Date): string {
  return new Date(date.getTime() + KST).toISOString().slice(0, 16).replace("T", " ");
}

// "2026-12-28"
export function formatKstDay(date: Date): string {
  return formatKstTime(date).slice(0, 10);
}
