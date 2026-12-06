import { describe, expect, test } from "bun:test";
import { SystemService } from "../src/server/system";
import { claudeLimitItems } from "../src/web/session-data";

const limits = {
  windows: [
    { key: "five_hour", label: "5時間", percent: 12, resets_at: 1_800_000_000 },
    { key: "seven_day", label: "週（全モデル）", percent: 80, resets_at: 1_800_500_000 },
    { key: "seven_day_opus", label: "週（Opus）", percent: 40, resets_at: null },
    { key: "seven_day_sonnet", label: "週（Sonnet）", percent: 0, resets_at: null },
  ],
  extra: { used: 30, limit: 100, percent: null },
  at: 0,
};

describe("セッション上の Claude の枠", () => {
  test("5時間・週は必ず、使っていないモデル別の週は出さない。月の追加利用は使用率を計算して出す。75%以上は警告", () => {
    const items = claudeLimitItems(limits);
    expect(items.map((i) => i.label)).toEqual(["5時間", "週", "週 Opus", "月の追加"]);
    expect(items[1].warn).toBe(true);
    expect(items[0].warn).toBe(false);
    expect(items[3].percent).toBe(30);
    expect(claudeLimitItems({ ...limits, extra: null }).some((i) => i.key === "extra")).toBe(false);
  });

  test("claudeLimits: bridge の使用量から枠だけを返す。取れなければ error", async () => {
    const bridge = (usage: unknown) => ({ request: async () => ({ usage }) });
    const ok = new SystemService(bridge({ h5: {}, d7: {}, messages_h5: 0, messages_d7: 0, oldest_h5: null, limits }) as never, null, [], (id) => id);
    expect(await ok.claudeLimits()).toEqual(limits);
    const old = new SystemService(bridge({ h5: {}, d7: {}, messages_h5: 0, messages_d7: 0, oldest_h5: null }) as never, null, [], (id) => id);
    expect("error" in (await old.claudeLimits())).toBe(true);
    const none = new SystemService(null as never, null, [], (id) => id);
    expect("error" in (await none.claudeLimits())).toBe(true);
  });

  test("claudeLimits: 片方の Claude のログインが切れていたら、もう片方（bridge ↔ 仲介）の枠を出す", async () => {
    const usage = (lim: unknown) => ({ h5: {}, d7: {}, messages_h5: 0, messages_d7: 0, oldest_h5: null, limits: lim });
    const bridge = (lim: unknown) => ({ request: async (m: { type: string }) => (m.type === "usage" ? { usage: usage(lim) } : {}) });
    const expired = { error: "Claude のログインの期限が切れている（次に Claude Code が動くと更新される）" };
    const hermesLimits = { ...limits, windows: limits.windows.slice(0, 2), at: 1 };
    const calls: string[] = [];
    const broker = (out: unknown) => async (...a: string[]) => {
      calls.push(a.join(" "));
      return a[0] === "usage" ? "{}" : JSON.stringify(out);
    };
    // Hermes のエージェント: 仲介（hermes ユーザーのログイン）を先に聞く。bridge が切れていても出る
    const s = new SystemService(bridge(expired) as never, broker(hermesLimits), [], (id) => id);
    expect(await s.claudeLimits(false, "hermes")).toEqual(hermesLimits);
    // 開発エージェント: bridge が切れていたら仲介の値。使用量の画面の limits も同じく埋まる
    expect(await s.claudeLimits(false, "bridge")).toEqual(hermesLimits);
    const u = await s.usage();
    expect("error" in u.claude ? null : u.claude.limits).toEqual(hermesLimits);
    // 仲介の結果は60秒使い回す
    expect(calls.filter((c) => c === "claude-limits").length).toBe(1);
    // 仲介が切れていて bridge が取れるなら bridge
    const s2 = new SystemService(bridge(limits) as never, broker({ error: "Hermes の Claude のログインの期限が切れている" }), [], (id) => id);
    expect(await s2.claudeLimits(false, "hermes")).toEqual(limits);
    // どちらも取れなければ、先に聞いた方の理由
    const s3 = new SystemService(bridge(expired) as never, broker({ error: "仲介の理由" }), [], (id) => id);
    expect(await s3.claudeLimits(false, "hermes")).toEqual({ error: "仲介の理由" });
    expect(await s3.claudeLimits(false, "bridge")).toEqual(expired);
    // 仲介が古い（claude-limits を知らない）ときは止まらずに error
    const old = new SystemService(bridge(expired) as never, async () => { throw new Error("plasmod-broker: usage"); }, [], (id) => id);
    expect("error" in (await old.claudeLimits(false, "hermes"))).toBe(true);
  });
});
