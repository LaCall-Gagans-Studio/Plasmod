// カードの選択肢（AI がカードを作るときに付ける、最大3つの提案）
import type { TaskChoice } from "./types";

export const MAX_CHOICES = 3;
const LABEL_MAX = 24;
const INSTRUCTION_MAX = 600;

/** 入力を揃える。ラベルが空のもの・重複は捨て、3つまで。指示が空ならラベルを指示にする */
export function normalizeChoices(input: unknown): TaskChoice[] {
  if (!Array.isArray(input)) return [];
  const out: TaskChoice[] = [];
  for (const c of input) {
    const raw = typeof c === "string" ? { label: c, instruction: "" } : (c as Partial<TaskChoice> | null);
    const label = String(raw?.label ?? "").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);
    if (!label || out.some((o) => o.label === label)) continue;
    const instruction = String(raw?.instruction ?? "").trim().slice(0, INSTRUCTION_MAX) || label;
    out.push({ label, instruction });
    if (out.length >= MAX_CHOICES) break;
  }
  return out;
}

/** DB の JSON 文字列から読む（壊れていたら空） */
export function parseChoices(raw: string | null | undefined): TaskChoice[] {
  if (!raw) return [];
  try {
    return normalizeChoices(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** 選択肢のボタンの id（choice-1 〜 choice-3） */
export const choiceId = (i: number) => `choice-${i + 1}`;
export const choiceIndex = (id: string): number => (/^choice-([1-3])$/.test(id) ? Number(id.slice(7)) - 1 : -1);
