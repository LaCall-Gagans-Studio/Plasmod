// エイリアス（別名）: メモ・タスクに付ける、検索で引くための呼び名。タグと違って仕分けには使わず、候補も出さない。
// 入力は Enter・改行で1つずつ区切る（空白は名前の一部として残す）。

export const ALIAS_LIMITS = { alias: 80, aliases: 20 } as const;

/** 空白をまとめて前後を落とし、空・重複（大小文字の違いも同じとみなす）を除いて、決まった数まで */
export function normalizeAliases(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const a of v) {
    if (typeof a !== "string") continue;
    const s = a.replace(/\s+/g, " ").trim().slice(0, ALIAS_LIMITS.alias);
    const k = s.toLowerCase();
    if (s && !seen.has(k)) (seen.add(k), out.push(s));
  }
  return out.slice(0, ALIAS_LIMITS.aliases);
}

/** DB に置いた JSON の文字列から戻す。壊れていたら空 */
export function parseAliases(text: string | null | undefined): string[] {
  if (!text) return [];
  try {
    return normalizeAliases(JSON.parse(text));
  } catch {
    return [];
  }
}

/** 入力欄の文字（改行で区切られているかもしれない）を、足すエイリアスに分ける */
export function splitAliasInput(text: string): string[] {
  return text.split(/\r?\n/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** 端末の中の検索で、題・本文と並べて当てる文字（小文字） */
export const aliasText = (aliases: readonly string[] | undefined) => (aliases ?? []).join("\n").toLowerCase();
