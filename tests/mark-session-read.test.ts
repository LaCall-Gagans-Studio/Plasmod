// セッションを既読にする（離れた瞬間・メニューの「既読にする」）: 端末の覚えがすぐ進み、表示の数え直しが呼ばれ、サーバーへ送る
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SessionInfo } from "../src/shared/types";
import { computeUnread, markSessionRead, subscribeSeen } from "../src/web/session-data";

const realFetch = globalThis.fetch;
const realStorage = (globalThis as { localStorage?: unknown }).localStorage;
let store: Map<string, string>;
let posts: { agents: Record<string, number>; sessions: Record<string, number> }[];

beforeEach(() => {
  store = new Map();
  posts = [];
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  globalThis.fetch = (async (_u: string, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 200 });
  }) as never;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { localStorage?: unknown }).localStorage = realStorage;
});

const seen = () => JSON.parse(store.get("gh-session-seen") ?? "{}") as Record<string, number>;

describe("markSessionRead", () => {
  test("端末の覚えをすぐ進め、数え直しを呼び、サーバーへ送る", async () => {
    let called = 0;
    const off = subscribeSeen(() => called++);
    const p = markSessionRead("alpha", "a", 500);
    // 送り終わる前に、覚えと数え直しは済んでいる（ネットワークを待たない）
    expect(seen()).toEqual({ "alpha:a": 500 });
    expect(called).toBe(1);
    await p;
    expect(posts).toEqual([{ agents: {}, sessions: { "alpha:a": 500 } }]);
    off();
  });

  test("小さい時刻では戻さず、送りもしない。それでも表示の数え直しは呼ぶ", async () => {
    await markSessionRead("alpha", "a", 500);
    posts.length = 0;
    let called = 0;
    const off = subscribeSeen(() => called++);
    await markSessionRead("alpha", "a", 300);
    expect(seen()).toEqual({ "alpha:a": 500 });
    expect(posts).toEqual([]);
    expect(called).toBe(1);
    off();
  });

  test("外した購読は呼ばれない", async () => {
    let called = 0;
    const off = subscribeSeen(() => called++);
    off();
    await markSessionRead("alpha", "a", 10);
    expect(called).toBe(0);
  });

  test("既読にしたあと数え直すと、そのセッションの未読が消え、ほかは残る（エージェント名は決め打ちしない）", async () => {
    const s = (id: string, last: number) => ({ agent: "agent-x", id, last, title: id }) as unknown as SessionInfo;
    const lists = [["agent-x", [s("a", 200), s("b", 150)]] as const];
    const before = computeUnread(lists, { agents: { "agent-x": 100 }, sessions: {} }, null);
    expect([...before.sessions].sort()).toEqual(["agent-x:a", "agent-x:b"]);
    await markSessionRead("agent-x", "a", 200);
    const after = computeUnread(lists, { agents: { "agent-x": 100 }, sessions: seen() }, null);
    expect([...after.sessions]).toEqual(["agent-x:b"]);
    expect(after.agents.has("agent-x")).toBe(true);
  });
});
