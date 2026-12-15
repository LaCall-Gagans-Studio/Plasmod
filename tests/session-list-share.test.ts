// セッション一覧の問い合わせを束ねる: サーバー（Coalescer・/api/sessions/:agent）と、端末側（fetchSessionList）
import { afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/server/app";
import { Coalescer } from "../src/server/coalesce";
import { Store } from "../src/server/store";
import type { SessionInfo } from "../src/shared/types";
import { LIST_SHARE_MS, fetchSessionList } from "../src/web/session-data";

const s = (agent: string, id: string, last: number): SessionInfo => ({ agent, id, title: `題 ${id}`, last, alive: true, working: false });

describe("Coalescer（同じ問い合わせを束ねる）", () => {
  test("実行中の問い合わせは1回にまとまる", async () => {
    const c = new Coalescer<number>(0);
    let n = 0;
    const run = async () => (n++, await Bun.sleep(5), n);
    const r = await Promise.all([c.get("a", run), c.get("a", run), c.get("a", run)]);
    expect(r).toEqual([1, 1, 1]);
    expect(n).toBe(1);
    // ttl が 0 なら終わったあとは覚えない
    await c.get("a", run);
    expect(n).toBe(2);
  });

  test("ttl のあいだは終わった結果を使い回し、過ぎたら取り直す。key ごとに別", async () => {
    let t = 1000;
    const c = new Coalescer<number>(100, () => t);
    let n = 0;
    const run = async () => ++n;
    expect(await c.get("a", run)).toBe(1);
    t += 50;
    expect(await c.get("a", run)).toBe(1);
    expect(await c.get("b", run)).toBe(2);
    t += 60;
    expect(await c.get("a", run)).toBe(3);
  });

  test("失敗は覚えない。forget で使い回しを捨てられる", async () => {
    const c = new Coalescer<number>(1000);
    let n = 0;
    await expect(c.get("a", async () => (n++, Promise.reject(new Error("x"))))).rejects.toThrow("x");
    expect(await c.get("a", async () => ++n)).toBe(2);
    expect(await c.get("a", async () => ++n)).toBe(2);
    c.forget("a");
    expect(await c.get("a", async () => ++n)).toBe(3);
  });
});

describe("API: /api/sessions/:agent", () => {
  function setup(ttl: number | undefined) {
    const store = new Store(":memory:");
    const calls: string[] = [];
    const sessions = {
      agents: () => [],
      list: async (agent: string) => (calls.push(agent), await Bun.sleep(5), [s(agent, "a", 2), s(agent, "b", 1)]),
      send: async () => "a",
    };
    const cfg = { devNoAuth: true, ...(ttl === undefined ? {} : { sessionListTtlMs: ttl }) };
    const app = createApp(cfg as never, { snapshot: () => ({}), subscribe: () => () => {} } as never, store, "/nonexistent", { sessions: sessions as never });
    const list = async (agent: string) => ((await (await app.request(`/api/sessions/${agent}`)).json()) as { sessions: SessionInfo[] }).sessions;
    const mark = (agent: string, id: string, body: unknown) => app.request(`/api/sessions/${agent}/${id}/mark`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { calls, list, mark, app };
  }

  test("同時の問い合わせは、エージェントごとに1回だけ聞く（エージェント名は決め打ちしない）", async () => {
    const { calls, list } = setup(0);
    await Promise.all([list("alpha"), list("alpha"), list("alpha"), list("beta-2")]);
    expect(calls.sort()).toEqual(["alpha", "beta-2"]);
  });

  test("ttl のあいだは使い回す。ピン留め・削除は使い回した一覧にもすぐ効く", async () => {
    const { calls, list, mark } = setup(60_000);
    expect((await list("alpha")).map((x) => x.id)).toEqual(["a", "b"]);
    await mark("alpha", "b", { pinned: true, title: "題 b" });
    expect((await list("alpha")).map((x) => x.id)).toEqual(["b", "a"]);
    await mark("alpha", "a", { hidden: true });
    expect((await list("alpha")).map((x) => x.id)).toEqual(["b"]);
    expect(calls).toEqual(["alpha"]);
  });

  test("送ったあとは使い回しを捨てて取り直す", async () => {
    const { calls, list, app } = setup(60_000);
    await list("alpha");
    await app.request("/api/sessions/alpha/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: null, text: "こんにちは" }) });
    await list("alpha");
    expect(calls).toEqual(["alpha", "alpha"]);
  });

  test("設定が無い（ttl 未指定）なら使い回さない", async () => {
    const { calls, list } = setup(undefined);
    await list("alpha");
    await list("alpha");
    expect(calls.length).toBe(2);
  });
});

describe("端末側 fetchSessionList", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function stub() {
    const urls: string[] = [];
    globalThis.fetch = (async (u: string) => {
      urls.push(String(u));
      await Bun.sleep(5);
      return new Response(JSON.stringify({ ok: true, sessions: [s("x", "a", urls.length)] }), { status: 200 });
    }) as never;
    return urls;
  }

  test("同時に呼んでも1回。直後は覚えを返し、時間が過ぎるか fresh なら取り直す", async () => {
    const urls = stub();
    let t = 10_000_000;
    const now = () => t;
    const [a, b, c] = await Promise.all([fetchSessionList("agent-one", { now }), fetchSessionList("agent-one", { now }), fetchSessionList("agent-one", { now })]);
    expect(urls.length).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
    t += LIST_SHARE_MS - 1;
    await fetchSessionList("agent-one", { now });
    expect(urls.length).toBe(1);
    await fetchSessionList("agent-one", { now, fresh: true });
    expect(urls.length).toBe(2);
    t += LIST_SHARE_MS * 2;
    await fetchSessionList("agent-one", { now });
    expect(urls.length).toBe(3);
    // 別のエージェントは別
    await fetchSessionList("agent-two", { now });
    expect(urls.length).toBe(4);
  });

  test("失敗は覚えない（次の呼び出しでやり直す）", async () => {
    let n = 0;
    globalThis.fetch = (async () => (n++ === 0 ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ ok: true, sessions: [] }), { status: 200 }))) as never;
    await expect(fetchSessionList("agent-err", { now: () => 1 })).rejects.toThrow();
    expect(await fetchSessionList("agent-err", { now: () => 1 })).toEqual([]);
    expect(n).toBe(2);
  });
});
