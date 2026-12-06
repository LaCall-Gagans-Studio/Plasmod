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
});
