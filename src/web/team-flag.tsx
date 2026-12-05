// チームフラッグ: メイン/サブの2色と模様から、Stellaris の国旗選択のように旗を組む
// 模様はごく単純な幾何学に限定していて、点数は小さく保つ。
import type { ReactElement } from "react";
import type { Team } from "../shared/types";

/** 旗の模様の種類。Stellaris の模様選択に相当する */
export const FLAG_PATTERNS = ["solid", "cross", "stripe", "chevron", "canton", "diagonal"] as const;
export type FlagPattern = (typeof FLAG_PATTERNS)[number];

export const FLAG_PATTERN_LABELS: Record<FlagPattern, string> = {
  solid: "無地",
  cross: "十字",
  stripe: "横帯",
  chevron: "山形",
  canton: "隅の四角",
  diagonal: "斜め分割",
};

/** 保存された値を安全に模様に直す（未知の値は無地） */
export const flagPatternOf = (s: unknown): FlagPattern =>
  (FLAG_PATTERNS as readonly string[]).includes(String(s)) ? (s as FlagPattern) : "solid";

const safeColor = (c: unknown, fallback: string): string =>
  /^#[0-9a-fA-F]{6}$/.test(String(c)) ? String(c).toLowerCase() : fallback;

/** Team.color をメインカラー、flag.subColor（無ければ color から派生）をサブカラーとして使う */
export function flagColors(t: Pick<Team, "color" | "flag">): { main: string; sub: string } {
  const main = safeColor(t.color, "#8fb8ff");
  const sub = safeColor(t.flag?.subColor, mixHex(main, "#000000", 0.32));
  return { main, sub };
}

/** 16進の2色を混ぜる（サブカラーの既定を作るのに使う） */
export function mixHex(a: string, b: string, t = 0.5): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const A = p(a);
  const B = p(b);
  return (
    "#" +
    A.map((v, i) => Math.round(v * (1 - t) + B[i] * t).toString(16).padStart(2, "0")).join("")
  );
}

/** 模様ごとに、サブ色の形をメイン色の地の上に重ねる（68x64 の旗の中） */
export function FlagPatternSvg({ pattern, sub }: { pattern: FlagPattern; sub: string }): ReactElement | null {
  switch (pattern) {
    case "cross":
      return (
        <g fill={sub}>
          <rect x="28" y="0" width="12" height="64" />
          <rect x="0" y="26" width="68" height="12" />
        </g>
      );
    case "stripe":
      return <rect x="0" y="23" width="68" height="18" fill={sub} />;
    case "chevron":
      return <path d="M0 0 L34 24 L0 48 Z" fill={sub} />;
    case "canton":
      return <rect x="0" y="0" width="26" height="20" fill={sub} />;
    case "diagonal":
      return <path d="M0 0 L68 0 L0 64 Z" fill={sub} />;
    default:
      return null;
  }
}

/** 旗型の SVG。旗は縦横 3:2 で、枠線はうっすら入れる */
export function TeamFlag({ team, width = 21 }: { team: Pick<Team, "color" | "flag">; width?: number }) {
  const { main, sub } = flagColors(team);
  const pattern = flagPatternOf(team.flag?.pattern);
  const h = Math.round(width * (2 / 3));
  return (
    <svg width={width} height={h} viewBox="0 0 68 64" aria-hidden="true" className="flex-none">
      <rect width="68" height="64" fill={main} />
      <FlagPatternSvg pattern={pattern} sub={sub} />
      <rect width="68" height="64" fill="none" stroke="var(--color-line)" strokeWidth="2" />
    </svg>
  );
}

/** 編集画面用: 模様を選ぶための小さな旗の一覧 */
export function PatternPicker({
  team,
  onPick,
} : {
  team: Pick<Team, "color" | "flag">;
  onPick: (p: FlagPattern) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="旗の模様">
      {FLAG_PATTERNS.map((p) => {
        const on = p === flagPatternOf(team.flag?.pattern);
        return (
          <button
            key={p}
            role="radio"
            aria-checked={on}
            title={FLAG_PATTERN_LABELS[p]}
            onClick={() => onPick(p)}
            className={`flex size-[30px] items-center justify-center rounded-md border ${on ? "border-ink" : "border-line-2"}`}
          >
            <TeamFlag team={{ ...team, flag: { ...team.flag, pattern: p } }} width={24} />
          </button>
        );
      })}
    </div>
  );
}
