// 滞留: 開いているタスクが、最後に動いて（updated_at）から状態ごとのしきい値の日数を過ぎたもの。
// 期日の無いタスクが沈んだままにならないよう、一覧で浮かせる。状態の意味や件数の数え方は変えない（見え方だけ）。
// しきい値はサーバーの PLASMOD_STALE_DAYS（例: doing=1,todo=14,inbox=7）。0 にした状態は滞留を見ない。

export type StaleStatus = "inbox" | "todo" | "doing";

/** 状態ごとのしきい値（日） */
export type StaleRule = Record<StaleStatus, number>;

export const STALE_STATUSES: StaleStatus[] = ["inbox", "todo", "doing"];

export const DEFAULT_STALE_RULE: StaleRule = { inbox: 7, todo: 14, doing: 1 };

export const DAY_MS = 86_400_000;

/** "doing=1,todo=14,inbox=7" を読む。書いていない・読めない状態は既定のまま */
export function parseStaleRule(raw: string | undefined, base: StaleRule = DEFAULT_STALE_RULE): StaleRule {
  const rule = { ...base };
  for (const part of (raw ?? "").split(",")) {
    const m = /^\s*(inbox|todo|doing)\s*[=:]\s*(\d+(?:\.\d+)?)\s*$/i.exec(part);
    if (m) rule[m[1].toLowerCase() as StaleStatus] = Number(m[2]);
  }
  return rule;
}

/** 最後に動いてからの日数（切り捨て） */
export function idleDays(updatedAt: number, now = Date.now()): number {
  return Math.max(0, Math.floor((now - updatedAt) / DAY_MS));
}

/** 滞留ならその日数、でなければ null */
export function staleDays(t: { status: string; updatedAt: number }, rule: StaleRule, now = Date.now()): number | null {
  const th = (rule as Record<string, number | undefined>)[t.status];
  if (!th || th <= 0) return null;
  return now - t.updatedAt >= th * DAY_MS ? idleDays(t.updatedAt, now) : null;
}
