import { describe, expect, test } from "bun:test";
import { talkTargets, talkText } from "../src/web/CardView";
import type { Card } from "../src/shared/types";

describe("この件について話す", () => {
  const card = { key: "apptask:3", kind: "reply", agent: "default", title: "田中商事 請求書の件", body: "10/31 払い", statusLabel: "返信の要否", createdAt: 1, options: [], source: "mail", url: "https://mail.google.com/x", appTaskId: 3 } as Card;
  test("最初のメッセージにカードの中身と、書いたコメントを入れる", () => {
    const t = talkText(card, "払っていい？");
    // 1行目がセッションの題名になるので、カードの題名を先頭に
    expect(t.split("\n")[0]).toBe("田中商事 請求書の件（相談）");
    expect(t).toContain("種類: 返信の要否");
    expect(t).toContain("元: mail");
    expect(t).toContain("リンク: https://mail.google.com/x");
    expect(t).toContain("タスク: #3（Plasmod）");
    expect(t).toContain("---\n10/31 払い\n---");
    expect(t).toContain("オーナーから: 払っていい？");
    expect(talkText(card, "")).toContain("意見をください");
  });
});

describe("話す相手の並び", () => {
  const agents = [
    { id: "default", name: "Mica", initial: "M", color: "#1" },
    { id: "reki", name: "レキ", initial: "レ", color: "#2" },
    { id: "acct", name: "リツ", initial: "リ", color: "#3" },
  ] as import("../src/shared/types").AgentProfile[];
  const card = { key: "k", kind: "reply", agent: "reki", title: "t", body: "", statusLabel: "x", createdAt: 1, options: [] } as unknown as Card;
  test("このカードの担当が先頭（コメントの宛先）。そのあと既定の AI、ほか。重複は1つ", () => {
    const t = talkTargets(agents, [{ id: "acct" }, { id: "reki" }, { id: "default" }], card);
    expect(t.map((x) => x.id)).toEqual(["reki", "default", "acct"]);
  });
  test("自分（me）は入らない。担当が一覧に無くても先頭に出る", () => {
    const t = talkTargets(agents, [{ id: "me" }], { ...card, agent: "reki", delegate: "me" } as Card);
    expect(t.map((x) => x.id)).toEqual(["reki", "default"]);
  });
});

describe("任せ先に出さないチームの人は、話す相手に出ない", () => {
  const agents = [
    { id: "default", name: "Mica", initial: "M", color: "#1" },
    { id: "reki", name: "レキ", initial: "レ", color: "#2", team: "work" },
    { id: "auditor", name: "監査", initial: "監", color: "#3", team: "watch" },
  ] as import("../src/shared/types").AgentProfile[];
  const teams = [
    { id: "work", name: "実働", color: "#111111", delegable: true },
    { id: "watch", name: "監察", color: "#222222", delegable: false },
  ] as import("../src/shared/types").Team[];
  const avail = [{ id: "reki" }, { id: "auditor" }, { id: "default" }];
  const card = { key: "k", kind: "reply", agent: "reki", title: "t", body: "", statusLabel: "x", createdAt: 1, options: [] } as unknown as Card;
  test("監察のチームは出さない", () => {
    expect(talkTargets(agents, avail, card, teams).map((x) => x.id)).toEqual(["reki", "default"]);
  });
  test("設定で「任せられる」にすれば出る", () => {
    const on = teams.map((t) => ({ ...t, delegable: true }));
    expect(talkTargets(agents, avail, card, on).map((x) => x.id)).toEqual(["reki", "default", "auditor"]);
  });
  test("カードの担当は、任せ先に出さないチームでも宛先として残る", () => {
    expect(talkTargets(agents, avail, { ...card, agent: "auditor" } as Card, teams).map((x) => x.id)).toEqual(["auditor", "default", "reki"]);
  });
});
