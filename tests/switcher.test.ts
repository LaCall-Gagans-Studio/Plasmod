import { describe, expect, test } from "bun:test";
import type { SessionInfo } from "../src/shared/types";
import { placeOfHash, previousOf, pushTrail, recentPlaces, recentSessions, sessionOfHash, targetOf } from "../src/web/switcher";
import { firstLine } from "../src/server/sessions";

describe("最近開いたタスク・メモ", () => {
  test("画面の場所から覚える形を作る。新規・送る前（負の id）・一覧は覚えない", () => {
    expect(placeOfHash("#/memo/12")).toBe("@memo:12");
    expect(placeOfHash("#/todo/5?from=pj")).toBe("@todo:5");
    expect(placeOfHash("#/memo/new")).toBeNull();
    expect(placeOfHash("#/memo/-3")).toBeNull();
    expect(placeOfHash("#/memo/voice")).toBeNull();
    expect(placeOfHash("#/todos")).toBeNull();
    expect(placeOfHash("#/session/reki/abc")).toBeNull();
  });
  test("候補は今開いているものを省いて新しい順。飛び先はタスク・メモとセッションで分ける", () => {
    let trail: string[] = [];
    for (const k of ["@memo:1", "@todo:2", "@memo:3", "@memo:1"]) trail = pushTrail(trail, k);
    expect(trail).toEqual(["@memo:1", "@memo:3", "@todo:2"]);
    expect(recentPlaces(trail, "@memo:1")).toEqual(["@memo:3", "@todo:2"]);
    expect(recentPlaces(trail, null, 2)).toEqual(["@memo:1", "@memo:3"]);
    expect(targetOf("@todo:2")).toBe("#/todo/2");
    expect(targetOf("@memo:3")).toBe("#/memo/3");
    expect(targetOf("reki:abc/def")).toBe("#/session/reki/abc%2Fdef");
  });
});

describe("返事の1行目", () => {
  test("空行・コードの囲み・区切り線を飛ばし、Markdown の印を外す", () => {
    expect(firstLine("\n\n# 見出し\n本文")).toBe("見出し");
    expect(firstLine("```ts\nconst a = 1;\n```\n作りました！")).toBe("作りました！");
    expect(firstLine("---\n> **PR** を出しました")).toBe("PR を出しました");
    expect(firstLine("- [x] [#151](https://example.com) をマージ")).toBe("#151 をマージ");
    expect(firstLine("1. `bun test` が通った")).toBe("bun test が通った");
    expect(firstLine("| a | b |\n|---|---|")).toBe("| a | b |");
    expect(firstLine("")).toBe("");
    expect(firstLine("あ".repeat(200))).toHaveLength(140);
  });
});

const s = (agent: string, id: string, last: number, extra: Partial<SessionInfo> = {}): SessionInfo => ({ agent, id, title: id, last, alive: true, working: false, ...extra });

describe("セッションの切り替え（右端の縦3点）", () => {
  test("画面の URL から今のセッションを読む。新しいセッションとほかの画面は無し", () => {
    expect(sessionOfHash("#/session/default/abc")).toBe("default:abc");
    expect(sessionOfHash("#/session/reki/20261207_1%3A2")).toBe("reki:20261207_1:2");
    expect(sessionOfHash("#/session/default/new")).toBeNull();
    expect(sessionOfHash("#/memos")).toBeNull();
    expect(sessionOfHash("#/session")).toBeNull();
  });

  test("開いた順を先頭に積み、同じものは前から外す。上限で切る", () => {
    expect(pushTrail([], "a:1")).toEqual(["a:1"]);
    expect(pushTrail(["b:1", "a:1"], "a:1")).toEqual(["a:1", "b:1"]);
    expect(pushTrail(["b", "c", "d"], "a", 3)).toEqual(["a", "b", "c"]);
  });

  test("1回押すと、セッションの中では1つ前へ。ほかの画面では最後に開いたセッションへ", () => {
    const trail = ["a:1", "b:2", "c:3"];
    expect(previousOf(trail, "a:1")).toBe("b:2");
    expect(previousOf(trail, null)).toBe("a:1");
    expect(previousOf(["a:1"], "a:1")).toBeNull();
    expect(previousOf([], null)).toBeNull();
    // 行って戻ると、2つを行き来する
    let t = pushTrail(pushTrail([], "a:1"), "b:2");
    const back = previousOf(t, "b:2");
    expect(back).toBe("a:1");
    t = pushTrail(t, back as string);
    expect(previousOf(t, "a:1")).toBe("b:2");
  });

  test("直近の一覧: 作業中・承認待ちが先、あとは新しい順。今のものと cron は省き、5件まで", () => {
    const list = [
      s("a", "old", 1),
      s("a", "cur", 100),
      s("b", "cron", 99, { cron: true }),
      s("b", "new", 90),
      s("c", "busy", 10, { working: true }),
      s("c", "wait", 5, { waiting: true }),
      s("a", "m1", 50),
      s("a", "m2", 40),
      s("a", "m3", 30),
    ];
    const got = recentSessions(list, "a:cur").map((x) => x.id);
    expect(got).toEqual(["busy", "wait", "new", "m1", "m2"]);
    expect(recentSessions(list, null, 2).map((x) => x.id)).toEqual(["busy", "wait"]);
  });
});
