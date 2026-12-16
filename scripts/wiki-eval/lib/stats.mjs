// 95% Wilson 신뢰 구간. n이 0이면 구간이 없다.
const Z = 1.96;

export function wilson(k, n) {
  if (!(n > 0)) return null;
  const p = k / n;
  const z2 = Z * Z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

// 구간을 정수 퍼센트로 적는다. 구간을 좁혀 보이지 않게 바깥쪽으로 반올림한다(아래는 내림, 위는 올림, 0~100).
export function percentInterval(lo, hi) {
  const low = Math.max(0, Math.floor(lo * 100));
  const high = Math.min(100, Math.ceil(hi * 100));
  return `${low}~${high}%`;
}
