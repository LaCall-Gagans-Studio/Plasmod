// チャットの既読を端末間で共有する: サーバー側の保存・マージと、端末側のまとめ方
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { FixtureSource } from "../src/server/kanban";
import { Store } from "../src/server/store";
import { mergeSeen, seenDelta } from "../src/web/session-data";

const FIXTURE = join(import.meta.dir, "../fixtures/board.json");

function setup() {
  const store = new Store(":memory:");
  const cfg = { ...config, devNoAuth: true };
  const hub = new Hub(cfg, new FixtureSource(FIXTURE), store, null, null);
  const app = createApp(cfg, hub, store, ".", {});
  const post = (body: unknown) => app.request("/api/chat-seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = async () => (await app.request("/api/chat-seen")).json() as Promise<{ agents: Record<string, number>; sessions: Record<string, number> }>;
  return { store, post, get };
}

describe("既読の共有（サーバー）", () => {
  test("送った既読を別の端末が取れる", async () => {
    const { post, get } = setup();
    expect((await post({ agents: { reki: 100 }, sessions: { "reki:a": 150 } })).status).toBe(200);
    const b = await get();
    expect(b.agents).toEqual({ reki: 100 });
    expect(b.sessions).toEqual({ "reki:a": 150 });
  });

  test("古い時刻で上書きされない（大きいほうが残る）", async () => {
    const { post, get } = setup();
    await post({ agents: { reki: 200 }, sessions: { "mica:x": 300 } });
    await post({ agents: { reki: 100 }, sessions: { "mica:x": 250 } });
    const b = await get();
    expect(b.agents.reki).toBe(200);
    expect(b.sessions["mica:x"]).toBe(300);
  });

  test("基準が進んだら、それ以下のセッションの覚えは捨てる（増え続けない）", async () => {
    const { post, get } = setup();
    await post({ agents: { reki: 100 }, sessions: { "reki:a": 150, "reki:b": 400, "rekix:c": 150 } });
    await post({ agents: { reki: 300 }, sessions: {} });
    const b = await get();
    expect(Object.keys(b.sessions).sort()).toEqual(["reki:b", "rekix:c"]);
  });

  test("不正な値は無視する", async () => {
    const { post, get } = setup();
    await post({ agents: { "Bad Name": 1, ok: "x", neg: -1, fine: 5 }, sessions: { nocolon: 5, "a:b": Number.NaN, "a:c": 7 } });
    const b = await get();
    expect(b.agents).toEqual({ fine: 5 });
    expect(b.sessions).toEqual({ "a:c": 7 });
    expect((await post("zzz")).status).toBe(200);
  });
});

describe("既読の共有（端末側）", () => {
  const e = { agents: {}, sessions: {} };
  test("mergeSeen はキーごとに大きいほう", () => {
    const m = mergeSeen({ agents: { a: 1, b: 9 }, sessions: { "a:x": 5 } }, { agents: { a: 3 }, sessions: { "a:y": 2, "a:x": 4 } });
    expect(m).toEqual({ agents: { a: 3, b: 9 }, sessions: { "a:x": 5, "a:y": 2 } });
    expect(mergeSeen(e, e)).toEqual(e);
  });
  test("seenDelta は、サーバーに無い・サーバーより新しいものだけ", () => {
    const d = seenDelta({ agents: { a: 3, b: 9 }, sessions: { "a:x": 5 } }, { agents: { a: 3, b: 4 }, sessions: { "a:x": 5 } });
    expect(d).toEqual({ agents: { b: 9 }, sessions: {} });
  });
});
