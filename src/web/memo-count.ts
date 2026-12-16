// メモの右下に出す数。文字数が既定で、長押しで単語数などに切り替える（選んだものは端末に覚える）
export type CountMode = "chars" | "nospace" | "words" | "lines" | "read";

export const COUNT_MODES: { id: CountMode; label: string; unit: string }[] = [
  { id: "chars", label: "文字数", unit: "文字" },
  { id: "nospace", label: "文字数（空白・改行なし）", unit: "文字" },
  { id: "words", label: "単語数", unit: "語" },
  { id: "lines", label: "行数", unit: "行" },
  { id: "read", label: "読む時間の目安", unit: "分" },
];

/** 日本語を読む速さ（文字/分）の目安 */
const READ_CPM = 500;

const segmenter = (() => {
  try {
    return typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("ja", { granularity: "word" }) : null;
  } catch {
    return null;
  }
})();

const chars = (s: string) => Array.from(s).length;

/** 単語の数。日本語は辞書で区切る（Intl.Segmenter）。使えない環境では空白区切り */
export function countWords(s: string): number {
  if (!s.trim()) return 0;
  if (!segmenter) return s.split(/\s+/).filter(Boolean).length;
  let n = 0;
  for (const seg of segmenter.segment(s)) if (seg.isWordLike) n++;
  return n;
}

/** 数の本体（単位なし）。読む時間は、中身があれば最低 1 分 */
export function countOf(mode: CountMode, body: string): number {
  switch (mode) {
    case "chars":
      return chars(body);
    case "nospace":
      return chars(body.replace(/\s/g, ""));
    case "words":
      return countWords(body);
    case "lines":
      return body === "" ? 0 : body.split("\n").length;
    case "read": {
      const n = chars(body.replace(/\s/g, ""));
      return n === 0 ? 0 : Math.max(1, Math.round(n / READ_CPM));
    }
  }
}

export function countLabel(mode: CountMode, body: string): string {
  const unit = COUNT_MODES.find((m) => m.id === mode)?.unit ?? "";
  const n = countOf(mode, body);
  return `${mode === "read" && n > 0 ? "約 " : ""}${n.toLocaleString("ja-JP")} ${unit}`;
}

const KEY = "gh-memo-count-mode";
export function loadCountMode(): CountMode {
  try {
    const v = localStorage.getItem(KEY);
    return COUNT_MODES.some((m) => m.id === v) ? (v as CountMode) : "chars";
  } catch {
    return "chars";
  }
}
export function saveCountMode(m: CountMode) {
  try {
    localStorage.setItem(KEY, m);
  } catch {
    /* 覚えられなくても動く */
  }
}
