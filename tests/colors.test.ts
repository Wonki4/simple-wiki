import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 글자와 배경의 대비는 4.5 이상이어야 읽기 편하다(WCAG AA). 색 값을 바꿀 때 밝은 화면과 어두운 화면을 함께 지킨다.
const css = readFileSync("src/app/globals.css", "utf8");
type Rgb = number[];
const tokens = (block: string) => Object.fromEntries(
  [...block.matchAll(/--([\w-]+):\s*#([0-9a-f]{6})/gi)].map(([, name, hex]) => [name, [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16))]),
) as Record<string, Rgb>;
const darkAt = css.indexOf("@media (prefers-color-scheme: dark)");
const light = tokens(css.slice(0, darkAt));
const themes = { "밝은 화면": light, "어두운 화면": { ...light, ...tokens(css.slice(darkAt, css.indexOf("/* ── Base"))) } };

const luminance = (color: Rgb) => {
  const [r, g, b] = color.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [dark, bright] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (bright + 0.05) / (dark + 0.05);
};
// `background: color-mix(…, var(--색) N%, transparent)` 로 칠한 칸의 실제 바탕색.
const tinted = (selector: string, theme: Record<string, Rgb>) => {
  const rule = css.match(new RegExp(`\\${selector} \\{[^}]*background: color-mix\\(in \\w+, var\\(--([\\w-]+)\\) (\\d+)%, transparent\\)`));
  if (!rule) throw new Error(`${selector}의 바탕색을 찾지 못했습니다`);
  const share = Number(rule[2]) / 100;
  return theme[rule[1]].map((v, i) => v * share + theme.surface[i] * (1 - share));
};

describe.each(Object.entries(themes))("%s의 글자 대비", (_, theme) => {
  it.each(["ink", "ink-2", "muted", "faint", "accent-strong", "link", "danger"])("%s", (text) => {
    for (const background of ["surface", "bg", "surface-2"])
      expect(contrast(theme[text], theme[background]), background).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    [".badge-bot", "accent-strong"], [".badge-restricted", "accent-strong"],
    [".notice-warn", "ink-2"], [".notice-warn", "link"], [".notice-error", "ink-2"], [".notice-error", "link"],
  ])("%s 위의 %s", (selector, text) => {
    expect(contrast(theme[text], tinted(selector, theme))).toBeGreaterThanOrEqual(4.5);
  });
});
