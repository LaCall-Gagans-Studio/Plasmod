import { describe, expect, test } from "bun:test";
import { createApp } from "../src/server/app";
import { config } from "../src/server/config";
import { isSubscriptionProvider, parsePlans, SystemService } from "../src/server/system";
import { resetIn } from "../src/web/usage-chart";

function fakes() {
  const bridgeCalls: Record<string, unknown>[] = [];
  const brokerCalls: string[][] = [];
  const bridge = {
    connected: true,
    request: async (o: Record<string, unknown>) => {
      bridgeCalls.push(o);
      if (o.type === "usage") return { usage: { h5: { "claude-opus": 1200 }, d7: { "claude-opus": 50000 }, messages_h5: 3, messages_d7: 40, oldest_h5: 1 } };
      if (o.type === "get_models" || o.type === "set_model") return { models: { chat: o.type === "set_model" ? o.model : null, worker: null }, choices: ["opus", "sonnet"] };
      if (o.type === "fs_list") {
        if (String(o.path).includes(".env")) throw new Error("見せない場所: .env");
        return { path: o.path, items: [{ name: "README.md", dir: false, size: 8, mtime: 1, locked: false }] };
      }
      if (o.type === "fs_read") return { path: o.path, size: 8, binary: false, text: "# hello\n" };
      throw new Error("unknown");
    },
  };
  const broker = async (...args: string[]) => {
    brokerCalls.push(args);
    if (args[0] === "usage") return JSON.stringify({ default: { h5: { tokens: 1, cost: 0, sessions: 1 }, d7: { tokens: 2, cost: 0, sessions: 1 }, d30: { tokens: 3, cost: 0.5, sessions: 2 }, models: [] } });
    if (args[0] === "agents") return JSON.stringify([{ id: "dev", model: { provider: "nous", model: "hermes-4" }, soul: null, files: {}, skills: [] }]);
    if (args[0] === "models") return JSON.stringify({ acct1: { current: { provider: "nous", model: "hermes-4" }, choices: [{ provider: "nous", model: "hermes-4" }, { provider: "openai-codex", model: "gpt-5", note: "ChatGPT Plus" }] } });
    if (args[0] === "balance") return JSON.stringify({ provider: "openrouter", label: "OpenRouter", total: 50, used: 12.5, remaining: 37.5, unit: "USD", error: null });
    if (args[0] === "set-model") return "{}";
    if (args[0] === "credits") return JSON.stringify({ logged_in: true, paid_access: false, reason: "out_of_credits", plan: "Plus", monthly: 110, subscription_remaining: 19.32, purchased_remaining: 0, total_remaining: 19.32, period_end: null, error: null });
    if (args[0] === "fs-list") return JSON.stringify({ path: "", items: [] });
    throw new Error("unknown");
  };
  const names = (id: string) => ({ dev: "開発くん", acct1: "経理くん", default: "ハブ" })[id] ?? id;
  const svc = new SystemService(bridge as never, broker, [{ name: "Claude Pro", usd: 20 }, { name: "Nous", usd: 100 }], names);
  return { svc, bridgeCalls, brokerCalls };
}

describe("システム", () => {
  test("使用量: Claude（bridge）と Hermes（仲介）をまとめ、1分はキャッシュする", async () => {
    const { svc, bridgeCalls } = fakes();
    const u = await svc.usage();
    expect(u.monthlyUsd).toBe(120);
    expect("error" in u.claude ? null : u.claude.h5).toEqual({ "claude-opus": 1200 });
    expect(u.hermes.default).toMatchObject({ d30: { cost: 0.5 } });
    await svc.usage();
    expect(bridgeCalls.filter((c) => c.type === "usage").length).toBe(1);
    await svc.usage(true);
    expect(bridgeCalls.filter((c) => c.type === "usage").length).toBe(2);
  });

  test("providerOf: プロファイルがいま使っている provider を返す（知らないプロファイルは null）", async () => {
    const { svc } = fakes();
    expect(await svc.providerOf("acct1")).toBe("nous");
    expect(await svc.providerOf("nobody")).toBeNull();
  });

  test("Nous 以外の残高: 総額が分かれば枠として、同じ形（NousCredits）にそろえる", async () => {
    const { svc } = fakes();
    const c = await svc.balance("acct1");
    expect(c).toMatchObject({ label: "OpenRouter", monthly: 50, subscriptionRemaining: 37.5, totalRemaining: 37.5 });
    expect(c.error).toBeUndefined();
  });

  test("Nous 以外は接続先の名前で分けずに全部聞く。サブスクは枠、トップアップは残高。同じアカウントはまとめる", async () => {
    const brokerCalls: string[][] = [];
    const sub = (pct: number) => ({
      provider: "claude-subscription-directsdk-experimental", label: "Claude", kind: "subscription", plan: "Max",
      windows: [{ label: "Current session", percent: pct, resets_at: "2026-12-13T09:00:00+00:00", scope: "account" }],
      details: ["Extra usage: off"], unsupported: false, total: null, used: null, remaining: null, unit: "USD", error: null,
    });
    const broker = async (...args: string[]) => {
      brokerCalls.push(args);
      if (args[0] === "models")
        return JSON.stringify({
          reki: { current: { provider: "claude-subscription-directsdk-experimental", model: "opus" }, choices: [] },
          strategy: { current: { provider: "claude-subscription-directsdk-experimental", model: "opus" }, choices: [] },
          yomo: { current: { provider: "custom", model: "glm" }, choices: [] },
          oc: { current: { provider: "opencode-zen", model: "x" }, choices: [] },
          mica: { current: { provider: "nous", model: "x" }, choices: [] },
        });
      if (args[0] === "balance" && args[1] === "yomo") return JSON.stringify({ provider: "custom", label: "Venice", kind: "topup", total: null, used: null, remaining: 3, unit: "USD", error: null });
      if (args[0] === "balance" && args[1] === "reki") return JSON.stringify(sub(25));
      if (args[0] === "balance" && args[1] === "strategy") return JSON.stringify(sub(25.4));
      if (args[0] === "balance" && args[1] === "oc") return JSON.stringify({ provider: "opencode-zen", label: "OpenCode Zen", kind: "unknown", unsupported: true, windows: [], details: [], total: null, used: null, remaining: null, unit: "USD", error: null });
      throw new Error("unknown");
    };
    const svc = new SystemService(null as never, broker, [], (id) => id);
    const b = await svc.balances();
    expect(brokerCalls.filter((a) => a[0] === "balance").map((a) => a[1]).sort()).toEqual(["oc", "reki", "strategy", "yomo"]);
    expect(b.map((x) => x.profiles)).toEqual([["reki", "strategy"], ["yomo"], ["oc"]]);
    const claude = b[0]!.credits;
    expect(claude.kind).toBe("subscription");
    expect(claude.plan).toBe("Max");
    expect(claude.windows).toEqual([{ label: "Current session", percent: 25, resetsAt: "2026-12-13T09:00:00+00:00" }]);
    expect(claude.details).toEqual(["Extra usage: off"]);
    expect(b[1]!.credits).toMatchObject({ kind: "topup", totalRemaining: 3 });
    expect(b[2]!.credits).toMatchObject({ kind: "unknown", unsupported: true });
    expect(b[2]!.credits.error).toBeUndefined();
  });

  test("サブスク（directsdk）は許可リストに無くても同じ接続先のモデルを選べ、effort も出す", async () => {
    const calls: string[][] = [];
    const broker = async (...args: string[]) => {
      calls.push(args);
      if (args[0] === "models") return JSON.stringify({ reki: { current: { provider: "claude-subscription-directsdk-experimental", model: "opus" }, choices: [], effort: "medium" }, old: { current: { provider: "nous", model: "x" }, choices: [] } });
      return "{}";
    };
    const svc = new SystemService(null as never, broker, [], (id) => id);
    const ms = await svc.models();
    const reki = ms.find((m) => m.key === "hermes:reki")!;
    expect(reki.choices.map((c) => [c.id, c.current])).toEqual([["sub:opus", true], ["sub:sonnet", false], ["sub:haiku", false]]);
    expect(reki.effort).toEqual({ current: "medium", choices: ["none", "low", "medium", "high", "xhigh", "max"] });
    expect(ms.find((m) => m.key === "hermes:old")!.effort).toBeUndefined();
    await svc.setModel("hermes:reki", "sub:sonnet");
    expect(calls.at(-1)).toEqual(["set-sub-model", "reki", "sonnet"]);
    await expect(svc.setModel("hermes:reki", "sub:gpt-5")).rejects.toThrow();
    await expect(svc.setModel("hermes:old", "sub:opus")).rejects.toThrow();
    await svc.setEffort("hermes:reki", "high");
    expect(calls.at(-1)).toEqual(["set-effort", "reki", "high"]);
    await expect(svc.setEffort("hermes:reki", "ultra")).rejects.toThrow();
    await expect(svc.setEffort("hermes:../x", "high")).rejects.toThrow();
  });

  test("Claudeサブスクの自動候補と現在モデルは全プロファイルで読みやすい名前になる", async () => {
    const provider = "claude-subscription-directsdk-experimental";
    const svc = new SystemService(null as never, async () => JSON.stringify({ strategy: {
      current: { provider, model: "sonnet" },
      choices: [{ provider, model: "sonnet" }, { provider, model: "opus", label: "Claude Opus" }, { provider, model: "haiku" }], extras: [],
    }, legacy: { current: { provider, model: "haiku" }, choices: [] } }), [], (id) => id);
    const models = await svc.models();
    expect(models[0]!.current).toBe("Claude Sonnet");
    expect(models[0]!.choices.map((c) => c.label)).toEqual(["Claude Sonnet", "Claude Opus", "Claude Haiku"]);
    expect(models[1]!.current).toBe("Claude Haiku");
    expect(models[1]!.choices.map((c) => c.label)).toEqual(["Claude Opus", "Claude Sonnet", "Claude Haiku"]);
  });

  test("新しい仲介で絞った候補に、サーバーが購読候補を足し戻さない", async () => {
    const svc = new SystemService(null as never, async () => JSON.stringify({ reki: {
      current: { provider: "claude-subscription-directsdk-experimental", model: "opus" },
      choices: [{ provider: "claude-subscription-directsdk-experimental", model: "opus" }], extras: [],
    } }), [], (id) => id);
    expect((await svc.models())[0]!.choices.map((c) => c.id)).toEqual(["0"]);
  });

  test("統合候補の由来を表示し、root の編集対象には追加候補だけを返す", async () => {
    const current = { provider: "nous", model: "primary" };
    const extra = { provider: "custom", model: "extra" };
    const broker = async () => JSON.stringify({ reki: { current, choices: [
      { ...current, sources: ["いまのモデル", "別名: l"] },
      { ...extra, note: "管理者登録", sources: ["サブスク", "追加候補", "追加候補"] },
    ], extras: [extra] }, design: { current, choices: [current], extras: [] } });
    const svc = new SystemService(null as never, broker, [], (id) => id);
    const models = await svc.models();
    expect(models[0]!.choices[0]!.note).toBe("登録元：いまのモデル・別名: l");
    expect(models[0]!.choices[1]!.note).toBe("管理者登録 ｜ 登録元：サブスク・手動で登録");
    expect(models[1]!.choices[0]!.note).toBe("");
    expect((await svc.modelAllowlist()).models).toEqual({ reki: [extra], design: [] });
    expect((await svc.modelAllowlist()).current.reki).toEqual(current);
  });

  test("開発エージェントの effort: bridge が返せば会話・カンバンそれぞれに出し、bridge に渡す", async () => {
    const sent: Record<string, unknown>[] = [];
    const bridge = {
      connected: true,
      request: async (o: Record<string, unknown>) => {
        sent.push(o);
        if (o.type === "get_models") return { models: { chat: "opus", worker: null }, choices: ["opus", "sonnet"], efforts: { chat: "high", worker: null }, effort_choices: ["low", "medium", "high", "xhigh", "max"] };
        return { efforts: {} };
      },
    };
    const svc = new SystemService(bridge as never, null, [], (id) => id);
    const ms = await svc.models();
    expect(ms.find((m) => m.key === "dev:chat")!.effort!.current).toBe("high");
    expect(ms.find((m) => m.key === "dev:worker")!.effort!.current).toBeNull();
    await svc.setEffort("dev:worker", "max");
    expect(sent.at(-1)).toEqual({ type: "set_effort", target: "worker", effort: "max" });
  });

  test("枠のリセット表示: 1日未満は残り時間、それ以上は日時", () => {
    const now = new Date(2026, 11, 6, 9, 0).getTime();
    expect(resetIn(null, now)).toBe("");
    expect(resetIn(now / 1000 - 1, now)).toBe("まもなくリセット");
    expect(resetIn(now / 1000 + 3 * 3600 + 12 * 60, now)).toBe("リセットまであと3時間12分");
    expect(resetIn(now / 1000 + 5 * 60, now)).toBe("リセットまであと5分");
    expect(resetIn(new Date(2026, 11, 9, 10, 0).getTime() / 1000, now)).toBe("12/9(水) 10:00 にリセット");
  });

  test("Nous のクレジット: 仲介の返事を形をそろえて返し、5分はキャッシュする", async () => {
    const { svc, brokerCalls } = fakes();
    const c = await svc.credits();
    expect(c).toMatchObject({ paidAccess: false, reason: "out_of_credits", monthly: 110, subscriptionRemaining: 19.32, periodEnd: null });
    expect(c.error).toBeUndefined();
    await svc.credits();
    expect(brokerCalls.filter((a) => a[0] === "credits").length).toBe(1);
    await svc.credits(true);
    expect(brokerCalls.filter((a) => a[0] === "credits").length).toBe(2);
  });

  test("モデル: 開発くん（会話・カンバン）と Hermes のプロファイル。切り替えは許可されたものだけ", async () => {
    const { svc, bridgeCalls, brokerCalls } = fakes();
    const ms = await svc.models();
    expect(ms.map((m) => [m.key, m.name, m.current])).toEqual([
      ["dev:chat", "開発くん（会話）", "claude · 既定"],
      ["dev:worker", "開発くん（カンバン）", "claude · sonnet"],
      ["hermes:acct1", "経理くん", "nous · hermes-4"],
    ]);
    expect(ms[2].choices[1]).toEqual({ id: "1", label: "openai-codex · gpt-5", note: "ChatGPT Plus", current: false });
    expect(ms[2].choices[0].current).toBe(true);
    expect(ms[1].choices.map((c) => c.current)).toEqual([false, true]);
    await svc.setModel("dev:worker", "opus");
    expect(bridgeCalls.at(-1)).toEqual({ type: "set_model", target: "worker", model: "opus" });
    await svc.setModel("hermes:acct1", "1");
    expect(brokerCalls.at(-1)).toEqual(["set-model", "acct1", "1"]);
    for (const [k, c] of [["hermes:acct1", "gpt-5"], ["hermes:../x", "0"], ["dev:other", "opus"], ["evil", "0"]])
      await expect(svc.setModel(k, c)).rejects.toThrow("切り替えられない");
  });

  test("Hermes に dev があるとき: Claude Code を入れていなければ Hermes の dev だけ、入れていれば Claude Code の dev だけ（#28）", async () => {
    const { svc } = fakes();
    svc.claudeEnabled = () => false;
    expect((await svc.agents()).map((a) => [a.id, a.kind, a.model])).toEqual([["dev", "hermes", "nous · hermes-4"]]);
    expect((await svc.models()).map((m) => m.key)).toEqual(["hermes:acct1"]);
    svc.claudeEnabled = () => true;
    expect((await svc.agents()).map((a) => [a.id, a.kind])).toEqual([["dev", "claude-code"]]);
  });

  test("API: ファイルの拒否は 403、知らない場所はエラー", async () => {
    const { svc } = fakes();
    const app = createApp({ ...config, devNoAuth: true }, {} as never, {} as never, ".", { system: svc });
    const ok = await app.request("/api/system/fs/work?read=1&path=repo/README.md");
    expect(((await ok.json()) as { text: string }).text).toBe("# hello\n");
    expect((await app.request("/api/system/fs/work?path=repo/.env")).status).toBe(403);
    expect((await app.request("/api/system/fs/root?path=")).status).toBe(500);
    const set = await app.request("/api/system/models", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: "dev:chat", choice: "opus" }) });
    expect(((await set.json()) as { ok: boolean }).ok).toBe(true);
  });

  test("月額の設定の読み込み", () => {
    expect(parsePlans('[{"name":"A","usd":20},{"name":"B"}]')).toEqual([{ name: "A", usd: 20 }]);
    expect(parsePlans("x")).toEqual([]);
  });
});
