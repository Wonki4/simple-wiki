// 검색어를 낱말로 나누고, 결과에 보여 줄 구절을 만든다. 언어를 가리지 않는다.

const MAX_TERMS = 20;
const EXCERPT_LENGTH = 180;
const EXCERPT_LEAD = 50;
const QUOTED_OR_WORD = /["“”]([^"“”]+)["“”]|(\S+)/gu;
// 낱말을 둘러싼 문장부호. 앞의 마침표(.env)와 뒤의 # %(C#, 100%)는 뜻이 있어 남긴다.
// 뒤쪽은 20자까지만 뗀다. 끝이 없으면 괄호만 수천 개 넣은 검색어에서 길이의 제곱만큼 걸린다.
const WRAPPING = /^["'“”‘’([{<「『（]+|["'“”‘’)\]}>」』）.,;:!?。、，！？]{1,20}$/gu;
const PLAIN_LETTERS: Record<string, string> = { đ: "d", ø: "o", ł: "l", ς: "σ" };

/** 대소문자, 악센트, 전각·반각을 없앤 글. DB의 wiki_search_text와 같은 규칙이다. */
export function foldText(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFKC").replace(/[đøłς]/g, c => PLAIN_LETTERS[c]);
}

export function searchTerms(query: string): string[] {
  const terms = new Map<string, string>();
  for (const [, phrase, word] of query.matchAll(QUOTED_OR_WORD)) {
    const term = phrase === undefined ? word.replace(WRAPPING, "") || word : phrase.trim().replace(/\s+/g, " ");
    const key = foldText(term);
    if (key.trim() && !terms.has(key)) terms.set(key, term);
    if (terms.size === MAX_TERMS) break;
  }
  return [...terms.values()];
}

/** 본문 조각에서 낱말이 가장 많이 모인 곳을 잘라 낱말에 [[HL]] 표시를 붙인다. */
export function searchExcerpt(text: string, terms: string[]): string {
  // 접은 글의 자리에서 원래 글의 자리를 찾는다. 반각 ﾊﾞ나 풀어 쓴 한글처럼 여러 글자가 하나로 합쳐지는 것은 묶어서 접는다.
  let folded = "";
  const origin: number[] = [];
  for (const { 0: piece, index } of text.matchAll(/[\u1100-\u11ff]+|[\s\S][\u0300-\u036f\u3099\u309a\uff9e\uff9f]*/gu)) {
    const plain = foldText(piece);
    for (let i = 0; i < plain.length; i++) origin.push(index);
    folded += plain;
  }
  origin.push(text.length);

  const hits: { start: number; end: number; term: number }[] = [];
  terms.map(foldText).forEach((needle, term) => {
    for (let at = needle ? folded.indexOf(needle) : -1; at >= 0; at = folded.indexOf(needle, at + needle.length)) {
      hits.push({ start: at, end: at + needle.length, term });
    }
  });
  hits.sort((a, b) => a.start - b.start || b.end - a.end);

  // 창을 앞에서 뒤로 한 번만 옮기며 그 안의 낱말 수를 센다. 자리마다 다시 세면 낱말이 수만 번 나오는 글에서 서버가 멈춘다.
  const fitting = hits.filter(h => h.end - h.start <= EXCERPT_LENGTH);
  const byEnd = [...fitting].sort((a, b) => a.end - b.end);
  const inside = new Map<number, number>();
  let from = 0;
  let most = 0;
  let entering = 0;
  let leaving = 0;
  for (const { start } of hits) {
    const left = Math.max(0, start - EXCERPT_LEAD);
    for (; entering < byEnd.length && byEnd[entering].end <= left + EXCERPT_LENGTH; entering++) {
      inside.set(byEnd[entering].term, (inside.get(byEnd[entering].term) ?? 0) + 1);
    }
    for (; leaving < fitting.length && fitting[leaving].start < left; leaving++) {
      const count = inside.get(fitting[leaving].term)! - 1;
      if (count) inside.set(fitting[leaving].term, count);
      else inside.delete(fitting[leaving].term);
    }
    if (inside.size > most) { most = inside.size; from = left; }
  }
  let to = Math.min(folded.length, from + EXCERPT_LENGTH);
  const shown = hits.filter(h => h.start >= from && h.end <= to);
  // 낱말 가운데에서 시작하거나 끝나지 않게 가까운 빈칸까지 줄인다. 강조할 낱말은 건드리지 않는다.
  if (from > 0) {
    const space = folded.slice(from, Math.min(from + 20, shown[0]?.start ?? to)).search(/\s/);
    if (space >= 0) from += space + 1;
  }
  if (to < folded.length) {
    const tail = Math.max(to - 20, shown.at(-1)?.end ?? from);
    const space = folded.slice(tail, to).search(/\s\S*$/);
    if (space >= 0) to = tail + space;
  }

  let excerpt = "";
  let at = from;
  for (let i = 0; i < shown.length;) {
    const { start } = shown[i];
    let { end } = shown[i];
    while (++i < shown.length && shown[i].start <= end) end = Math.max(end, shown[i].end);
    // 한 글자가 여러 글자로 접힌 자리(㎡ → m2)에서 끝나도 원래 글자를 통째로 강조한다.
    let last = end;
    while (origin[last] === origin[end - 1]) last++;
    excerpt += `${text.slice(origin[at], origin[start])}[[HL]]${text.slice(origin[start], origin[last])}[[/HL]]`;
    at = Math.max(last, end);
  }
  return (excerpt + text.slice(origin[at], origin[to])).trim();
}
