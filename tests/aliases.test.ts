// エイリアス（別名）: メモ・タスクに付け、検索で引ける。タグと違い空白を残し、候補は出さない
import { describe, expect, test } from "bun:test";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { normalizeAliases, parseAliases, splitAliasInput } from "../src/shared/aliases";

describe("エイリアスの形", () => {
  test("空白は残してまとめ、空・重複（大小文字違いも）を除く", () => {
    expect(normalizeAliases(["  鳥取 の 家 ", "", "PLASMOD", "plasmod", 3, "鳥取 の 家"])).toEqual(["鳥取 の 家", "PLASMOD"]);
    expect(normalizeAliases("x")).toEqual([]);
  });
  test("改行で区切る（Enter と同じ）", () => {
    expect(splitAliasInput("あ\nい う\r\n\n え ")).toEqual(["あ", "い う", "え"]);
  });
  test("壊れた JSON は空", () => {
    expect(parseAliases("{")).toEqual([]);
    expect(parseAliases(null)).toEqual([]);
    expect(parseAliases('["a","a"]')).toEqual(["a"]);
  });
});

describe("メモのエイリアス", () => {
  test("作る・変える・一覧と検索で引ける", () => {
    const s = new MemoStore(new Store(":memory:").db);
    const m = s.create({ title: "家の契約", body: "本文", aliases: ["ハウス", "賃貸 契約"] }, "app", 1000);
    expect(m.aliases).toEqual(["ハウス", "賃貸 契約"]);
    expect(s.list({ q: "ハウス" }).memos.map((x) => x.id)).toEqual([m.id]);
    expect(s.list({ q: "賃貸" }).memos[0]?.aliases).toEqual(["ハウス", "賃貸 契約"]);
    expect(s.list({ q: "べつもの" }).memos).toEqual([]);
    const u = s.update(m.id, { aliases: ["アパート"] }, "app", 2000);
    expect(u.aliases).toEqual(["アパート"]);
    expect(s.list({ q: "ハウス" }).memos).toEqual([]);
    expect(s.list({ q: "アパート" }).memos.length).toBe(1);
  });
  test("エイリアスを渡さない更新では消えない", () => {
    const s = new MemoStore(new Store(":memory:").db);
    const m = s.create({ title: "a", aliases: ["別名"] }, "app", 1000);
    expect(s.update(m.id, { title: "b" }, "app", 2000).aliases).toEqual(["別名"]);
  });
});

describe("タスクのエイリアス", () => {
  test("作る・変える・検索で引ける・変更は記録に残る", () => {
    const store = new Store(":memory:");
    const t = new TaskStore(store.db);
    const a = t.create({ title: "確定申告", aliases: ["税金"] }, "app", 1000);
    expect(a.aliases).toEqual(["税金"]);
    expect(t.list({ q: "税金" }).map((x) => x.id)).toEqual([a.id]);
    const b = t.update(a.id, { aliases: ["税金", "e-Tax"] }, "app", 2000);
    expect(b.aliases).toEqual(["税金", "e-Tax"]);
    expect(t.list({ q: "e-tax" }).map((x) => x.id)).toEqual([a.id]);
    expect(t.update(a.id, { title: "確定申告 2026" }, "app", 3000).aliases).toEqual(["税金", "e-Tax"]);
  });
});
