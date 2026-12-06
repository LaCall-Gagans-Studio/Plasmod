// 使用量の画面のための計算（描画なし。テストできるように分けている）
import type { ClaudeLimits, UsageDay, UsageSnapshot } from "../shared/types";
import { CLAUDE_AGENT, isSubscriptionProvider } from "../shared/types";

export type UsageMode = "tokens" | "cost";

export interface UsageRow {
  id: string;
  /** Claude のサブスク（つむぎ・レキ）。金額は API に換えた目安で、請求は月額だけ */
  subscription: boolean;
  /** 今の設定のモデル（仲介が古くて分からないときは30日でいちばん使ったモデル） */
  model: string;
  /** 30日でいちばん使ったモデルが今のモデルと違うときだけ（途中で替えたプロファイル） */
  topModel: string | null;
  /** days と同じ並び */
  values: number[];
  /** values のうちサブスクの接続先で動いた分（記録ごとに判定）。金額モードで請求分から外す */
  subValues: number[];
  total: number;
  subTotal: number;
  sessions: number;
}

/** 今日までの n 日（YYYY-MM-DD、端末の地方時）。古い順 */
export function lastDays(n: number, now = Date.now()): string[] {
  const out: string[] = [];
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  for (let i = n - 1; i >= 0; i--) {
    const x = new Date(d.getTime() - i * 86400_000);
    out.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`);
  }
  return out;
}

const pick = (d: UsageDay, mode: UsageMode) => (mode === "tokens" ? d.tokens : d.cost);

const pickSub = (d: UsageDay, mode: UsageMode) => (mode === "tokens" ? d.sub_tokens : d.sub_cost) ?? 0;

function spread(daily: UsageDay[] | undefined, days: string[], mode: UsageMode, get = pick): number[] {
  const by = new Map((daily ?? []).map((d) => [d.day, get(d, mode)]));
  return days.map((k) => Number(by.get(k)) || 0);
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** プロファイルごとの行。値の大きい順。Claude Code（開発エージェント）も Hermes のプロファイルと同じ形にそろえる */
export function usageRows(u: UsageSnapshot, mode: UsageMode, days: string[]): UsageRow[] {
  const rows: UsageRow[] = [];
  if (!("error" in u.claude) && u.claude.daily) {
    const values = spread(u.claude.daily, days, mode);
    const top = Object.entries(u.claude.d7).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    const total = sum(values);
    rows.push({ id: CLAUDE_AGENT, subscription: true, model: top.replace(/^claude-/, ""), topModel: null, values, subValues: values, total, subTotal: total, sessions: u.claude.d30?.sessions ?? 0 });
  }
  for (const [id, h] of Object.entries(u.hermes)) {
    if ("error" in h) continue;
    const subscription = isSubscriptionProvider(h.provider);
    const top = h.models[0]?.model ?? "";
    // 表示は今の設定のモデル。30日の1位が違う（途中で替えた）ときは補足に回す
    const model = h.model || top;
    const topModel = top && top !== model ? top : null;
    // daily が無い（仲介が古い）ときは、30日の合計だけを今日に置かず、行は出すが棒は空にする
    const values = spread(h.daily, days, mode);
    const total = h.daily ? sum(values) : mode === "tokens" ? h.d30.tokens : h.d30.cost;
    // サブスク分は記録ごとの接続先で分ける。仲介が古く sub_* が無いときは、今の設定の接続先で行ごと決める
    const perRecord = !!h.daily?.some((d) => d.sub_tokens !== undefined);
    const subValues = perRecord ? spread(h.daily, days, mode, pickSub) : subscription ? values : values.map(() => 0);
    const subTotal = perRecord || h.daily ? sum(subValues) : subscription ? total : 0;
    rows.push({ id, subscription, model, topModel, values, subValues, total, subTotal, sessions: h.d30.sessions });
  }
  return rows.sort((a, b) => b.total - a.total || a.id.localeCompare(b.id));
}

export interface Headline {
  label: string;
  value: string;
  sub: string;
  /** 0〜1。メーターとして出すとき */
  ratio: number | null;
  /** 日ごとの合計（小さな面グラフ用） */
  spark: number[] | null;
  warn: boolean;
}

/** 上に大きく出す4つ: 今日・30日・Claude の5時間枠・週の枠（枠が取れないときは 7日・セッション数） */
export function headlines(rows: UsageRow[], limits: ClaudeLimits | null, mode: UsageMode, fmt: (n: number) => string, now = Date.now()): Headline[] {
  const n = rows[0]?.values.length ?? 0;
  // 金額では、サブスク（API に換えた目安で、請求されない）を大きな数字に混ぜない
  // サブスクかどうかは記録ごと（subValues）。途中で従量からサブスクに替えた人の、前の従量分は請求分に残る
  const perDay = Array.from({ length: n }, (_, i) => rows.reduce((a, r) => a + (r.values[i] ?? 0) - (mode === "cost" ? (r.subValues[i] ?? 0) : 0), 0));
  const total = perDay.reduce((a, b) => a + b, 0);
  const today = perDay[n - 1] ?? 0;
  const week = perDay.slice(-7).reduce((a, b) => a + b, 0);
  const subTotal = rows.reduce((a, r) => a + r.subTotal, 0);
  const out: Headline[] = [
    { label: mode === "cost" ? "今日の請求分" : "今日", value: fmt(today), sub: mode === "cost" ? "サブスクは含めない" : "トークン", ratio: null, spark: perDay.slice(-14), warn: false },
    { label: mode === "cost" ? "30日の請求分" : "30日", value: fmt(total), sub: mode === "cost" && subTotal > 0 ? `7日 ${fmt(week)} · サブスク換算 ${fmt(subTotal)} は別` : `7日で ${fmt(week)}`, ratio: null, spark: perDay, warn: false },
  ];
  const win = (k: string) => limits?.windows.find((w) => w.key === k);
  for (const [k, label] of [["five_hour", "Claude 5時間枠"], ["seven_day", "Claude 週の枠"]] as const) {
    const w = win(k);
    if (w) out.push({ label, value: `${Math.round(w.percent)}%`, sub: resetIn(w.resets_at, now) || "サブスク全体", ratio: Math.min(1, w.percent / 100), spark: null, warn: w.percent >= 75 });
  }
  if (out.length < 4) out.push({ label: "使っているエージェント", value: String(rows.filter((r) => r.total > 0).length), sub: `全${rows.length}人のうち（30日）`, ratio: null, spark: null, warn: false });
  if (out.length < 4) out.push({ label: "セッション", value: String(rows.reduce((a, r) => a + r.sessions, 0)), sub: "30日", ratio: null, spark: null, warn: false });
  return out.slice(0, 4);
}

/** リセットまでの時間: 1日未満は「あと3時間12分」、それ以上は「12/9(水) 10:00」 */
export function resetIn(sec: number | null, now = Date.now()): string {
  if (sec === null) return "";
  const ms = sec * 1000 - now;
  if (ms <= 0) return "まもなくリセット";
  if (ms < 86400_000) {
    const h = Math.floor(ms / 3600_000);
    const m = Math.floor((ms % 3600_000) / 60_000);
    return `リセットまであと${h ? `${h}時間` : ""}${m}分`;
  }
  const d = new Date(sec * 1000);
  const wd = "日月火水木金土"[d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()}(${wd}) ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} にリセット`;
}

export const fmtTokens = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)));
export const fmtUsd = (n: number) => `$${n < 10 ? n.toFixed(2) : n < 1000 ? n.toFixed(1) : Math.round(n).toLocaleString("en-US")}`;
