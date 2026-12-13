import { describe, expect, test } from "bun:test";
import { accountKind, accountMeterView, creditsUsed, sameAccount, windowsCoveredBy } from "../src/shared/accounts";
import type { NousCredits } from "../src/shared/types";

const base: NousCredits = {
  paidAccess: null, reason: null, plan: null, monthly: null, subscriptionRemaining: null,
  purchasedRemaining: null, totalRemaining: null, periodEnd: null, at: 0,
};
const NOW = Date.parse("2026-12-13T05:00:00Z");

describe("creditsUsed", () => {
  test("月の枠を超えて残っている（繰り越し）ときは 0 使用で、超えた分を over に出す", () => {
    // 2026-12-13 の実測: Super の枠 $110 に対してサブスクの残り $158
    expect(creditsUsed({ ...base, monthly: 110, subscriptionRemaining: 158 })).toEqual({ used: 0, cap: 110, ratio: 0, over: 48 });
  });
  test("ふつうに使ったとき", () => {
    expect(creditsUsed({ ...base, monthly: 20, subscriptionRemaining: 5 })).toEqual({ used: 15, cap: 20, ratio: 0.75, over: 0 });
  });
});

describe("accountMeterView", () => {
  test("Nous: 枠を超えて残っているときは「$0 / $110」と見せず、使える残りの合計を出す", () => {
    const v = accountMeterView({ ...base, kind: "credits", label: "Nous", plan: "Super", monthly: 110, subscriptionRemaining: 158, purchasedRemaining: 4, totalRemaining: 162 }, NOW);
    expect(v.value).toBe("残り $162.00");
    expect(v.note).toContain("繰り越し");
    expect(v.note).toContain("買い足し分の残り $4.00");
    expect(v.warn).toBe(false);
  });
  test("トップアップ（Venice）: 残高だけ", () => {
    const v = accountMeterView({ ...base, kind: "topup", label: "Venice", totalRemaining: 20.925 }, NOW);
    expect(v.kind).toBe("topup");
    expect(v.value).toBe("残り $20.93");
    expect(v.ratio).toBeNull();
  });
  test("サブスク（接続先の名前を問わない）: 枠ごとの棒とリセット", () => {
    const v = accountMeterView({
      ...base, kind: "subscription", label: "ChatGPT", plan: "Plus",
      windows: [
        { label: "Session", percent: 25, resetsAt: "2026-12-13T08:00:00Z" },
        { label: "Week", percent: 80, resetsAt: "2026-12-16T05:00:00Z" },
      ],
    }, NOW);
    expect(v.value).toBe("80%");
    expect(v.warn).toBe(true);
    expect(v.rows.map((r) => r.value)).toEqual(["25%", "80%"]);
    expect(v.rows[0]!.note).toBe("リセットまであと3時間0分");
  });
  test("残高も枠も返さない接続先は灰色（エラーにしない）", () => {
    const v = accountMeterView({ ...base, kind: "unknown", label: "OpenCode", unsupported: true }, NOW);
    expect(v.muted).toBe(true);
    expect(v.failed).toBe(false);
    expect(v.note).toContain("返さない");
  });
  test("取れなかったときはオレンジの「?」", () => {
    const v = accountMeterView({ ...base, label: "Venice", error: "HTTP 500" }, NOW);
    expect(v.failed).toBe(true);
    expect(v.value).toBe("?");
  });
});

describe("accountKind（古い broker は kind を返さない）", () => {
  test("残高だけなら topup、枠があれば subscription、何もなければ unknown", () => {
    expect(accountKind({ ...base, totalRemaining: 3 })).toBe("topup");
    expect(accountKind({ ...base, windows: [{ label: "w", percent: 1, resetsAt: null }] })).toBe("subscription");
    expect(accountKind(base)).toBe("unknown");
  });
});

describe("同じアカウントの見分け", () => {
  const w = (percent: number, resetsAt: string | null) => ({ label: "x", percent, resetsAt });
  test("使用率とリセットが同じ枠は同じアカウント（聞いた時刻のずれは許す）", () => {
    const a = { ...base, kind: "subscription" as const, label: "Claude", windows: [w(25, "2026-12-13T09:00:00.25Z"), w(36, "2026-12-16T05:00:00Z")] };
    const b = { ...a, windows: [w(26, "2026-12-13T09:00:00.90Z"), w(36, "2026-12-16T05:00:00Z")] };
    expect(sameAccount(a, b)).toBe(true);
    expect(sameAccount(a, { ...b, windows: [w(60, "2026-12-13T09:00:00Z"), w(36, "2026-12-16T05:00:00Z")] })).toBe(false);
  });
  test("Claude の枠の箱に全部入っていれば、箱にまとめる", () => {
    expect(windowsCoveredBy([w(25, "2026-12-13T09:00:00Z")], [w(25, "2026-12-13T09:00:00Z"), w(36, "2026-12-16T05:00:00Z")])).toBe(true);
    expect(windowsCoveredBy([], [w(25, null)])).toBe(false);
  });
});
