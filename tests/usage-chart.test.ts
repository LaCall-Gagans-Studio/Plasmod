import { describe, expect, test } from "bun:test";
import type { UsageSnapshot } from "../src/shared/types";
import { budgetTiles, fmtTokens, fmtUsd, headlines, lastDays, usageRows } from "../src/web/usage-chart";

const now = new Date(2026, 11, 6, 9, 0).getTime();
const w = (tokens: number, cost: number, sessions = 1) => ({ tokens, cost, sessions });

function snap(): UsageSnapshot {
  return {
    claude: {
      h5: { "claude-opus-5-5": 10 },
      d7: { "claude-opus-5-5": 900, "claude-sonnet-5-5": 100 },
      messages_h5: 1,
      messages_d7: 3,
      oldest_h5: null,
      d30: w(1500, 3, 2),
      daily: [
        { day: "2026-12-06", tokens: 1000, cost: 2 },
        { day: "2026-11-20", tokens: 500, cost: 1 },
        { day: "2026-10-01", tokens: 999, cost: 9 }, // 30日の外は数えない
      ],
      limits: { windows: [{ key: "five_hour", label: "5時間", percent: 80, resets_at: now / 1000 + 3600 }, { key: "seven_day", label: "週（全モデル）", percent: 31, resets_at: null }], extra: null, at: now / 1000 },
    },
    hermes: {
      reki: { h5: w(0, 0), d7: w(300, 3), d30: w(300, 3), models: [{ model: "opus", tokens: 300, cost: 3 }], daily: [{ day: "2026-12-05", tokens: 300, cost: 3 }], provider: "claude-subscription-directsdk-experimental" },
      default: { h5: w(0, 0), d7: w(5000, 0.5), d30: w(9000, 1.5, 9), models: [{ model: "deepseek/deepseek-v4.1-flash", tokens: 9000, cost: 1.5 }], daily: [{ day: "2026-12-06", tokens: 9000, cost: 1.5 }], provider: "nous" },
      // 古い仲介（daily が無い）: 行は出す、合計は30日の数字
      old: { h5: w(0, 0), d7: w(0, 0), d30: w(70, 0.07), models: [] },
      broken: { error: "database is locked" },
    },
    plans: [],
    monthlyUsd: 0,
    at: now,
  };
}

describe("使用量のチャート", () => {
  test("lastDays: 今日までの30日、古い順", () => {
    const d = lastDays(30, now);
    expect(d.length).toBe(30);
    expect(d[29]).toBe("2026-12-06");
    expect(d[0]).toBe("2026-11-07");
  });

  test("usageRows: 開発エージェントと Hermes を同じ形で、多い順。サブスクに印", () => {
    const days = lastDays(30, now);
    const rows = usageRows(snap(), "tokens", days);
    expect(rows.map((r) => r.id)).toEqual(["default", "dev", "reki", "old"]);
    const dev = rows.find((r) => r.id === "dev")!;
    expect(dev.total).toBe(1500);
    expect(dev.subscription).toBe(true);
    expect(dev.model).toBe("opus-5-5");
    expect(dev.values[29]).toBe(1000);
    expect(rows.find((r) => r.id === "reki")!.subscription).toBe(true);
    expect(rows.find((r) => r.id === "default")!.subscription).toBe(false);
    expect(rows.find((r) => r.id === "old")!.total).toBe(70);
    expect(rows.find((r) => r.id === "old")!.values.every((v) => v === 0)).toBe(true);
    const cost = usageRows(snap(), "cost", days);
    expect(cost.find((r) => r.id === "dev")!.total).toBe(3);
  });

  test("headlines: 今日・30日・Claude の5時間枠・週の枠。75%以上は警告", () => {
    const days = lastDays(30, now);
    const c = snap().claude;
    const limits = !("error" in c) && c.limits && !("error" in c.limits) ? c.limits : null;
    const h = headlines(usageRows(snap(), "tokens", days), limits, "tokens", fmtTokens, now);
    expect(h.map((x) => x.label)).toEqual(["今日", "30日", "Claude 5時間", "Claude 週（全モデル）"]);
    expect(h[0].value).toBe("10k");
    expect(h[2]).toMatchObject({ value: "80%", warn: true, sub: "リセットまであと1時間0分" });
    expect(h[3].warn).toBe(false);
  });

  const nous = (monthly: number | null, left: number | null, total: number | null = left) => ({
    label: "Nous", paidAccess: true, reason: null, plan: null, monthly, subscriptionRemaining: left, purchasedRemaining: null, totalRemaining: total, periodEnd: null, at: 0,
  });

  test("headlines: Claude を使わない環境では、取れた枠・残高を使い切りに近い順に出す（決め打ちしない）", () => {
    const days = lastDays(30, now);
    const rows = usageRows(snap(), "tokens", days);
    const h = headlines(rows, null, "tokens", fmtTokens, now, [
      { credits: nous(100, 70) }, // 30%
      { credits: { ...nous(null, null, 4.5), label: "Venice" }, who: "よもすがら" }, // 残りだけ
      { credits: { ...nous(50, 5), label: "OpenRouter" } }, // 90%
    ]);
    expect(h.map((x) => x.label)).toEqual(["今日", "30日", "OpenRouter の枠", "Nous の枠"]);
    expect(h[2]).toMatchObject({ value: "90%", warn: true, sub: "$45.00 / $50.00" });
  });

  test("headlines: 枠と残高が混ざるとき、枠（使用率あり）を先に、残高は後に", () => {
    const days = lastDays(30, now);
    const h = headlines(usageRows(snap(), "tokens", days), null, "tokens", fmtTokens, now, [{ credits: { ...nous(null, null, 0), label: "Venice" }, who: "よもすがら" }, { credits: nous(100, 70) }]);
    expect(h.slice(2).map((x) => x.label)).toEqual(["Nous の枠", "Venice の残高"]);
    expect(h[3]).toMatchObject({ value: "$0.00", warn: true, sub: "よもすがら が使用" });
  });

  test("budgetTiles: Claude の枠と他の接続先の枠を同じ物差し（使用率）で比べる", () => {
    const c = snap().claude;
    const limits = !("error" in c) && c.limits && !("error" in c.limits) ? c.limits : null;
    const t = budgetTiles(limits, [{ credits: nous(100, 10) }], now);
    expect(t.map((x) => x.label)).toEqual(["Nous の枠", "Claude 5時間", "Claude 週（全モデル）"]);
  });

  test("headlines（金額）: サブスクの API 換算は請求分に混ぜず、別に書く", () => {
    const days = lastDays(30, now);
    const h = headlines(usageRows(snap(), "cost", days), null, "cost", fmtUsd, now);
    expect(h[0]).toMatchObject({ label: "今日の請求分", value: "$1.50" });
    expect(h[1].value).toBe("$1.50");
    expect(h[1].sub).toContain("サブスク換算 $6.00 は別");
  });

  test("headlines: 枠が取れないときは、使っている人数とセッション数で4つにする", () => {
    const days = lastDays(30, now);
    const h = headlines(usageRows(snap(), "tokens", days), null, "tokens", fmtTokens, now);
    expect(h.map((x) => x.label)).toEqual(["今日", "30日", "使っているエージェント", "セッション"]);
  });

  test("数字の書き方", () => {
    expect(fmtTokens(1_234_567)).toBe("1.2M");
    expect(fmtTokens(2_500_000_000)).toBe("2.5B");
    expect(fmtUsd(3.456)).toBe("$3.46");
    expect(fmtUsd(1234.5)).toBe("$1,235");
  });
});
