// 接続先のアカウント（残高・枠）の見分けと表示の中身。接続先の名前では分けず、返ってきた形（kind・枠・残高）で決める。
// サーバー（同じアカウントのプロファイルをまとめる）と画面（メーターの中身）で使う
import type { AccountKind, AccountWindow, NousCredits } from "./types";

const PCT_SLACK = 1.5; // 聞いた時刻がずれると使用率が少し動く
const RESET_SLACK_MS = 10 * 60_000;

const resetMs = (w: { resetsAt: string | null }) => (w.resetsAt ? Date.parse(w.resetsAt) : NaN);

/** 2つの枠が同じもの（同じアカウントの同じ枠）に見えるか。使用率とリセットの時刻で見る（名前は接続先ごとに違うので見ない） */
export function sameWindow(a: { percent: number | null; resetsAt: string | null }, b: { percent: number | null; resetsAt: string | null }): boolean {
  if (a.percent === null || b.percent === null || Math.abs(a.percent - b.percent) > PCT_SLACK) return false;
  const ra = resetMs(a), rb = resetMs(b);
  if (Number.isNaN(ra) || Number.isNaN(rb)) return Number.isNaN(ra) && Number.isNaN(rb);
  return Math.abs(ra - rb) <= RESET_SLACK_MS;
}

/** a の枠が全部 b の中にあるか（b のほうが枠が多くてよい） */
export function windowsCoveredBy(a: readonly { percent: number | null; resetsAt: string | null }[], b: readonly { percent: number | null; resetsAt: string | null }[]): boolean {
  return a.length > 0 && a.every((w) => b.some((x) => sameWindow(w, x)));
}

/** 同じアカウント（まとめて1つのメーターにしてよい）か */
export function sameAccount(a: NousCredits, b: NousCredits): boolean {
  if (a.error || b.error) return false;
  if (a.label !== b.label || a.kind !== b.kind || a.unit !== b.unit) return false;
  if (a.totalRemaining !== b.totalRemaining || a.monthly !== b.monthly) return false;
  const wa = a.windows ?? [], wb = b.windows ?? [];
  if (wa.length !== wb.length) return false;
  return wa.length === 0 || windowsCoveredBy(wa, wb);
}

/** 返ってきた形から払い方を決める（古い broker は kind を返さない） */
export function accountKind(c: NousCredits): AccountKind {
  if (c.kind) return c.kind;
  if (c.windows?.length) return "subscription";
  if (c.monthly !== null && c.monthly > 0 && c.subscriptionRemaining !== null) return c.label ? "topup" : "credits";
  if (c.totalRemaining !== null) return "topup";
  return "unknown";
}

/** 月の枠に対して使った額。残りが枠を超えている（繰り越し・日割りなど）ときは 0 使用で、超えた分を over に出す */
export function creditsUsed(c: NousCredits): { used: number; cap: number; ratio: number; over: number } | null {
  if (c.monthly === null || c.monthly <= 0 || c.subscriptionRemaining === null) return null;
  const used = Math.min(c.monthly, Math.max(0, c.monthly - c.subscriptionRemaining));
  return { used, cap: c.monthly, ratio: used / c.monthly, over: Math.max(0, c.subscriptionRemaining - c.monthly) };
}

export interface MeterRow {
  label: string;
  /** 0〜1。棒を出さないときは null */
  ratio: number | null;
  value: string;
  note?: string;
}

export interface AccountMeterView {
  kind: AccountKind;
  title: string;
  /** 右上の大きい数字 */
  value: string;
  /** 1本目の棒（0〜1）。出さないときは null */
  ratio: number | null;
  /** 枠ごとの棒（サブスク） */
  rows: MeterRow[];
  note: string;
  warn: boolean;
  /** 灰色で出す（エラーではないが中身が無い） */
  muted: boolean;
  /** 取れなかった（オレンジの「?」） */
  failed: boolean;
}

const WARN = 0.75;

/** リセットまでの時間（秒の時刻から）: 1日未満は「あと3時間12分」、それ以上は「12/9(水) 10:00」 */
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

/** ISO の時刻から（接続先の枠は ISO で来る） */
export function resetLabel(iso: string | null, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? "" : resetIn(t / 1000, now);
}

/** 秒の時刻（Claude の枠の箱）を ISO に */
export const secToIso = (sec: number | null) => (sec === null ? null : new Date(sec * 1000).toISOString());

/** メーター1つ分の中身。Nous・Venice・Claude・Codex・未知の接続先を同じ形にする */
export function accountMeterView(c: NousCredits, now = Date.now()): AccountMeterView {
  const kind = accountKind(c);
  const title = c.label ?? (kind === "credits" ? "Nous" : "API");
  const money = (n: number) => (c.unit ? `${n.toFixed(2)} ${c.unit}` : `$${n.toFixed(2)}`);
  const base = { kind, title, rows: [] as MeterRow[], muted: false, failed: false };
  const u = creditsUsed(c);
  const windows: AccountWindow[] = c.windows ?? [];

  if (c.error && !u && c.totalRemaining === null && windows.length === 0)
    return { ...base, value: "?", ratio: null, note: c.error, warn: true, failed: true };

  if (kind === "subscription" || windows.length) {
    const rows = windows.map((w) => ({
      label: w.label || "枠",
      ratio: w.percent === null ? null : w.percent / 100,
      value: w.percent === null ? "?" : `${Math.round(w.percent)}%`,
      note: resetLabel(w.resetsAt, now),
    }));
    const top = Math.max(-1, ...windows.map((w) => w.percent ?? -1));
    const extra = (c.details ?? []).slice(0, 2).join(" · ");
    return {
      ...base,
      value: top >= 0 ? `${Math.round(top)}%` : "?",
      ratio: null,
      rows,
      note: c.error ? `⚠ ${c.error}` : extra || "いちばん使っている枠の割合",
      warn: top / 100 >= WARN || !!c.error,
    };
  }

  if (u) {
    const parts = [
      c.paidAccess === false ? `⚠ 有料モデルが使えない状態と報告されている${c.reason ? `（${c.reason}）` : ""}` : "",
      u.over > 0 ? `月の枠 ${money(u.cap)} を超える残り ${money(u.over)}（繰り越しなど）` : "",
      c.purchasedRemaining ? `買い足し分の残り ${money(c.purchasedRemaining)}` : "",
      c.periodEnd ? `枠の更新 ${c.periodEnd.slice(0, 10)}` : "",
    ].filter(Boolean);
    // 枠を超えて残っているときは「$0 / $110」と見せず、使える残りの合計を出す
    const total = c.totalRemaining ?? (c.subscriptionRemaining ?? 0) + (c.purchasedRemaining ?? 0);
    return {
      ...base,
      value: u.over > 0 ? `残り ${money(total)}` : `${money(u.used)} / ${money(u.cap)}`,
      // 枠を超えて残っているときは、0% の棒を見せても意味が無いので出さない
      ratio: u.over > 0 ? null : u.ratio,
      note: parts.join(" · ") || (kind === "topup" ? "これまでの合計に対して使った額" : "月の枠に対して使った額"),
      warn: c.paidAccess === false || u.ratio >= WARN,
    };
  }

  if (c.totalRemaining !== null)
    return { ...base, value: `残り ${money(c.totalRemaining)}`, ratio: null, note: c.paidAccess === false ? "⚠ 有料モデルが使えない状態と報告されている" : "残高（枠は分からない）", warn: c.paidAccess === false };

  return { ...base, value: "—", ratio: null, note: "この接続先は残高も枠も返さない（使った量は上のグラフ）", warn: false, muted: true };
}
