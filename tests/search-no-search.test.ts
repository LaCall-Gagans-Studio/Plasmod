import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { FixtureSource } from "../src/server/kanban";
import { ProfileRegistry } from "../src/server/profiles";
import { Store } from "../src/server/store";

describe("検索に出さない（エージェント設定）", () => {
  test("PATCH で保存でき、その会話は /api/search に出ない。戻せば出る", async () => {
    const store = new Store(":memory:");
    const target = [{ id: "default", name: "A", initial: "A", color: "#8FB8FF" }];
    const registry = new ProfileRegistry(store.db, target, () => false);
    registry.setDiscovered(["default", "acct"]);
    const hub = new Hub({ ...config, devNoAuth: true }, new FixtureSource(join(import.meta.dir, "../fixtures/board.json")), store, null, null);
    hub.search.upsert("session", "acct/s1", "経理の会話", "請求書の件で相談した内容", 10);
    hub.search.upsert("session", "default/s2", "雑談", "請求書の件で雑談した内容", 20);
    const app = createApp({ ...config, devNoAuth: true }, hub, store, ".", { registry });
    const refs = async () => ((await (await app.request("/api/search?q=請求書")).json()) as { ref: string }[]).map((h) => h.ref).sort();

    expect(await refs()).toEqual(["acct/s1", "default/s2"]);
    const r = await app.request("/api/agents-settings/acct", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ noSearch: true }) });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { agents: { id: string; noSearch?: boolean }[] }).agents.find((a) => a.id === "acct")?.noSearch).toBe(true);
    expect(await refs()).toEqual(["default/s2"]);

    await app.request("/api/agents-settings/acct", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ noSearch: false }) });
    expect(await refs()).toEqual(["acct/s1", "default/s2"]);
  });
});
