// チャットの未読: エージェントだけでなく、どのセッションが未読かも分かる
import { describe, expect, test } from "bun:test";
import type { SessionInfo } from "../src/shared/types";
import { computeUnread } from "../src/web/session-data";

const s = (agent: string, id: string, last: number) => ({ agent, id, last, title: id }) as unknown as SessionInfo;

describe("未読（computeUnread）", () => {
  test("初めて見るエージェントは今の状態を既読にする", () => {
    const r = computeUnread([["reki", [s("reki", "a", 100)]]], { agents: {}, sessions: {} }, null);
    expect(r.agents.size).toBe(0);
    expect(r.seen.agents.reki).toBe(100);
  });

  test("基準より新しく動いたセッションだけが未読。エージェントにも丸", () => {
    const r = computeUnread([["reki", [s("reki", "a", 200), s("reki", "b", 90), s("reki", "c", 150)]]], { agents: { reki: 100 }, sessions: {} }, null);
    expect([...r.sessions].sort()).toEqual(["reki:a", "reki:c"]);
    expect(r.agents.has("reki")).toBe(true);
  });

  test("エージェントを開いただけでは既読にしない。開いたセッションだけ既読になり、他は残る", () => {
    const lists = [["reki", [s("reki", "a", 200), s("reki", "c", 150)]] as const];
    const r = computeUnread(lists, { agents: { reki: 100 }, sessions: {} }, { agent: "reki", session: null });
    expect([...r.sessions].sort()).toEqual(["reki:a", "reki:c"]);
    const r2 = computeUnread(lists, r.seen, { agent: "reki", session: "a" });
    expect([...r2.sessions]).toEqual(["reki:c"]);
    expect(r2.seen.sessions["reki:a"]).toBe(200);
    // 次に a が動けば、また未読
    const r3 = computeUnread([["reki", [s("reki", "a", 300), s("reki", "c", 150)]]], r2.seen, null);
    expect([...r3.sessions].sort()).toEqual(["reki:a", "reki:c"]);
  });

  test("未読が無くなったら基準を進め、セッションごとの覚えを捨てる", () => {
    const lists = [["reki", [s("reki", "a", 200)]] as const];
    const r = computeUnread(lists, { agents: { reki: 100 }, sessions: { "reki:a": 50, "mica:x": 10 } }, { agent: "reki", session: "a" });
    expect(r.agents.size).toBe(0);
    expect(r.seen.agents.reki).toBe(200);
    expect(r.seen.sessions).toEqual({ "mica:x": 10 });
  });

  test("ほかのエージェントの未読は、開いているエージェントと別に数える", () => {
    const r = computeUnread(
      [
        ["reki", [s("reki", "a", 200)]],
        ["mica", [s("mica", "x", 300)]],
      ],
      { agents: { reki: 100, mica: 100 }, sessions: {} },
      { agent: "reki", session: "a" },
    );
    expect([...r.agents]).toEqual(["mica"]);
    expect([...r.sessions]).toEqual(["mica:x"]);
  });
});
