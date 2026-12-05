// チームフラッグ: メイン/サブの2色と模様から、Stellaris の国旗選択のように旗を組む。
// 形は上から吊るしたリボン（下の端が V 字に切れている）。模様はリボンの形で切り抜く。
import { useId, type ReactElement } from "react";
import { FLAG_PATTERNS, type Team } from "../shared/types";
import { hexToHsv, hsvToHex } from "./color-picker";

export { FLAG_PATTERNS };
export type FlagPattern = (typeof FLAG_PATTERNS)[number];

export const FLAG_PATTERN_LABELS: Record<FlagPattern, string> = {
  solid: "無地",
  split_v: "左右",
  split_h: "上下",
  diagonal: "斜め",
  pale: "縦帯",
  fess: "横帯",
  cross: "十字",
  saltire: "斜め十字",
  chevron: "山形",
  triangle: "三角",
  quarters: "四分割",
  checker: "市松",
  stripe: "斜帯",
  stripes: "三本線",
  bends: "斜線",
  border: "縁取り",
  circle: "円",
  ring: "輪",
  canton: "隅",
  star: "星",
};

/** 模様を選んでいないチームの模様。チームごとに違って見えるよう id から決める（無地にはしない） */
const DEFAULT_CHOICES: FlagPattern[] = ["chevron", "split_v", "saltire", "fess", "diagonal", "cross", "circle", "pale"];
export function defaultPattern(id: string): FlagPattern {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return DEFAULT_CHOICES[h % DEFAULT_CHOICES.length];
}

/** 保存された値を模様に直す。未指定はチームの既定、未知の値は無地 */
export function flagPatternOf(s: unknown, id = ""): FlagPattern {
  if (s === undefined || s === null || s === "") return defaultPattern(id);
  return (FLAG_PATTERNS as readonly string[]).includes(String(s)) ? (s as FlagPattern) : "solid";
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const safeColor = (c: unknown, fallback: string): string => (HEX.test(String(c)) ? String(c).toLowerCase() : fallback);

/** 16進の2色を混ぜる */
export function mixHex(a: string, b: string, t = 0.5): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const A = p(a);
  const B = p(b);
  return "#" + A.map((v, i) => Math.round(v * (1 - t) + B[i] * t).toString(16).padStart(2, "0")).join("");
}

/** サブカラーの既定: メインと同じ色相で、はっきり明暗が分かれる色（明るいメインには深い色、暗いメインには生成り色） */
export function defaultSub(main: string): string {
  const { h, s, v } = hexToHsv(main);
  return v > 0.55 ? hsvToHex({ h, s: Math.max(0.55, Math.min(0.85, s + 0.35)), v: 0.3 }) : hsvToHex({ h, s: 0.1, v: 0.96 });
}

/** Team.color をメイン、flag.subColor（無ければ既定のサブ）をサブとして使う */
export function flagColors(t: Pick<Team, "color" | "flag">): { main: string; sub: string } {
  const main = safeColor(t.color, "#8fb8ff");
  const sub = safeColor(t.flag?.subColor, defaultSub(main));
  return { main, sub };
}

/** リボンの外形（40x56）。下の端が V 字に切れている */
export const RIBBON = "M0 0 H40 V56 L20 45 L0 56 Z";
const W = 40;
const H = 56;

function star(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.42 : r;
    pts.push(`${(cx + Math.cos(a) * rr).toFixed(2)} ${(cy + Math.sin(a) * rr).toFixed(2)}`);
  }
  return `M${pts.join(" L")} Z`;
}

/** 模様ごとに、サブ色の形をメイン色の地の上に重ねる（40x56 の中。外形で切り抜く前提） */
export function FlagPatternSvg({ pattern, sub }: { pattern: FlagPattern; sub: string }): ReactElement | null {
  switch (pattern) {
    case "split_v":
      return <rect x={W / 2} y="0" width={W / 2} height={H} fill={sub} />;
    case "split_h":
      return <rect x="0" y="26" width={W} height={H} fill={sub} />;
    case "diagonal":
      return <path d={`M${W} 0 V${H} H0 Z`} fill={sub} />;
    case "pale":
      return <rect x="13" y="0" width="14" height={H} fill={sub} />;
    case "fess":
      return <rect x="0" y="17" width={W} height="13" fill={sub} />;
    case "cross":
      return (
        <g fill={sub}>
          <rect x="15.5" y="0" width="9" height={H} />
          <rect x="0" y="17" width={W} height="9" />
        </g>
      );
    case "saltire":
      return <path d={`M0 0 L${W} ${H} M${W} 0 L0 ${H}`} stroke={sub} strokeWidth="8" />;
    case "chevron":
      return <path d="M0 10 L20 26 L40 10 V23 L20 39 L0 23 Z" fill={sub} />;
    case "triangle":
      return <path d="M0 0 H40 L20 30 Z" fill={sub} />;
    case "quarters":
      return (
        <g fill={sub}>
          <rect x="20" y="0" width="20" height="24" />
          <rect x="0" y="24" width="20" height={H} />
        </g>
      );
    case "checker":
      return (
        <g fill={sub}>
          {Array.from({ length: 24 }, (_, i) => {
            const c = i % 4;
            const r = Math.floor(i / 4);
            return (c + r) % 2 ? <rect key={i} x={c * 10} y={r * 10} width="10" height="10" /> : null;
          })}
        </g>
      );
    case "stripe":
      return <path d={`M0 0 L${W} ${H}`} stroke={sub} strokeWidth="12" />;
    case "stripes":
      return (
        <g fill={sub}>
          <rect x="0" y="7" width={W} height="7" />
          <rect x="0" y="21" width={W} height="7" />
          <rect x="0" y="35" width={W} height="7" />
        </g>
      );
    case "bends":
      return (
        <g stroke={sub} strokeWidth="4.5">
          {[-40, -24, -8, 8, 24, 40].map((o) => (
            <path key={o} d={`M${o} 0 L${o + W} ${H}`} />
          ))}
        </g>
      );
    case "border":
      return <path d={RIBBON} fill="none" stroke={sub} strokeWidth="9" strokeLinejoin="round" />;
    case "circle":
      return <circle cx="20" cy="22" r="10.5" fill={sub} />;
    case "ring":
      return <circle cx="20" cy="22" r="10" fill="none" stroke={sub} strokeWidth="4.5" />;
    case "canton":
      return <rect x="0" y="0" width="18" height="22" fill={sub} />;
    case "star":
      return <path d={star(20, 23, 13)} fill={sub} />;
    default:
      return null;
  }
}

/** リボン型の旗。width に対して高さは 1.4 倍 */
export function TeamFlag({ team, width = 16, className = "" }: { team: Pick<Team, "color" | "flag"> & { id?: string }; width?: number; className?: string }) {
  const clip = `gh-flag-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const { main, sub } = flagColors(team);
  const pattern = flagPatternOf(team.flag?.pattern, team.id ?? "");
  return (
    <svg width={width} height={Math.round(width * 1.4)} viewBox={`-1 -1 ${W + 2} ${H + 2}`} aria-hidden="true" className={`flex-none ${className}`}>
      <defs>
        <clipPath id={clip}>
          <path d={RIBBON} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect width={W} height={H} fill={main} />
        <FlagPatternSvg pattern={pattern} sub={sub} />
        {/* 上の端に少し影を入れて、吊るした布に見せる */}
        <rect width={W} height="5" fill="#000" opacity="0.12" />
      </g>
      <path d={RIBBON} fill="none" stroke="rgba(0,0,0,0.18)" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

/** 編集画面用: 模様を選ぶための小さな旗の一覧 */
export function PatternPicker({ team, onPick }: { team: Pick<Team, "color" | "flag"> & { id?: string }; onPick: (p: FlagPattern) => void }) {
  const cur = flagPatternOf(team.flag?.pattern, team.id ?? "");
  return (
    <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10" role="radiogroup" aria-label="旗の模様">
      {FLAG_PATTERNS.map((p) => {
        const on = p === cur;
        return (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={FLAG_PATTERN_LABELS[p]}
            title={FLAG_PATTERN_LABELS[p]}
            onClick={() => onPick(p)}
            className={`flex flex-col items-center gap-0.5 rounded-xl py-1.5 transition-colors ${on ? "bg-ink/10 ring-2 ring-ink" : "hover:bg-chip"}`}
          >
            <TeamFlag team={{ ...team, flag: { ...team.flag, pattern: p } }} width={20} />
            <span className="text-[9.5px] text-mute">{FLAG_PATTERN_LABELS[p]}</span>
          </button>
        );
      })}
    </div>
  );
}
