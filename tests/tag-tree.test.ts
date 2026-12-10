import { describe, expect, test } from "bun:test";
import { MemoStore, normalizeTags } from "../src/server/memos";
import { Store } from "../src/server/store";
import { tagMatches } from "../src/shared/tag-path";
import { localList } from "../src/web/memo-sync";
import { tagRows, tagTree } from "../src/web/tag-tree";
import type { Memo } from "../src/shared/types";

describe("設定のタグの木（tagTree）", () => {
  test("「/」で束ね、件数の多い順を保ち、束の名前そのもののタグも1つの束にまとめる", () => {
    const tree = tagTree(["旅", "email/a@b", "仕事", "email", "email/c/d", "email/c/e"]);
    expect(tree.map((n) => n.path)).toEqual(["旅", "email", "仕事"]);
    const email = tree[1];
    expect(email).toMatchObject({ label: "email", isTag: true, count: 3 });
    expect(email.children.map((c) => [c.label, c.isTag, c.count])).toEqual([
      ["a@b", true, 0],
      ["c", false, 2],
    ]);
    expect(email.children[1].children.map((c) => c.path)).toEqual(["email/c/d", "email/c/e"]);
    expect(tree[0]).toMatchObject({ isTag: true, children: [], count: 0 });
  });
});

const MAIL = "email/tohma.a.hello.jp@gmail.com";
const none = new Set<string>();

describe("ネストしたタグ", () => {
  test("email/アドレス はそのまま1つのタグとして保存できる（長いアドレスも切れない）", () => {
    expect(normalizeTags([MAIL])).toEqual([MAIL]);
    const long = `email/${"a".repeat(30)}.very.long.address@example-company.co.jp`;
    expect(long.length).toBeGreaterThan(40);
    expect(normalizeTags([long])).toEqual([long]);
  });

  test("サジェストは先頭の階層だけ。ネストしたものは束に畳み、開くと中身が出る", () => {
    const all = ["旅", MAIL, "email/a@example.com", "開発"];
    expect(tagRows(all, [], "", none)).toEqual([
      { kind: "tag", tag: "旅", label: "旅", depth: 0 },
      { kind: "group", path: "email", label: "email", count: 2, depth: 0, open: false },
      { kind: "tag", tag: "開発", label: "開発", depth: 0 },
    ]);
    expect(tagRows(all, [], "", new Set(["email"]))).toEqual([
      { kind: "tag", tag: "旅", label: "旅", depth: 0 },
      { kind: "group", path: "email", label: "email", count: 2, depth: 0, open: true },
      { kind: "tag", tag: MAIL, label: "tohma.a.hello.jp@gmail.com", depth: 1 },
      { kind: "tag", tag: "email/a@example.com", label: "a@example.com", depth: 1 },
      { kind: "tag", tag: "開発", label: "開発", depth: 0 },
    ]);
  });

  test("束の名前そのもの（email）もタグなら、開いた中の先頭に出る。選び済みは出ない。束が空になれば消える", () => {
    const all = ["email", MAIL];
    expect(tagRows(all, [], "", new Set(["email"])).map((r) => (r.kind === "tag" ? r.tag : `[${r.path}]`))).toEqual(["[email]", "email", MAIL]);
    expect(tagRows(all, [MAIL], "", none)).toEqual([{ kind: "tag", tag: "email", label: "email", depth: 0 }]);
    expect(tagRows(all, ["email", MAIL], "", none)).toEqual([]);
  });

  test("2段以上のネストも段ごとに畳む", () => {
    const all = ["a/b/c", "a/b/d", "a/e"];
    expect(tagRows(all, [], "", none)).toEqual([{ kind: "group", path: "a", label: "a", count: 3, depth: 0, open: false }]);
    expect(tagRows(all, [], "", new Set(["a"])).map((r) => (r.kind === "group" ? `[${r.path}${r.open ? "-" : "+"}]` : r.tag))).toEqual(["[a-]", "[a/b+]", "a/e"]);
    expect(tagRows(all, [], "", new Set(["a", "a/b"])).map((r) => (r.kind === "group" ? `[${r.path}${r.open ? "-" : "+"}]` : r.tag))).toEqual(["[a-]", "[a/b-]", "a/b/c", "a/b/d", "a/e"]);
  });

  test("文字を入れたら、束を使わず一致したタグを全部出す（大文字小文字・先頭の # は無視）", () => {
    const all = ["旅", MAIL, "email/a@example.com"];
    expect(tagRows(all, [], "gmail", none).map((r) => r.kind === "tag" && r.tag)).toEqual([MAIL]);
    expect(tagRows(all, [], "#EMAIL", new Set()).map((r) => r.kind === "tag" && r.tag)).toEqual([MAIL, "email/a@example.com"]);
  });

  test("email で絞ると email/… も入る（email2 や memo-email は入らない）", () => {
    expect(tagMatches("email", "email")).toBe(true);
    expect(tagMatches(MAIL, "email")).toBe(true);
    expect(tagMatches("email2", "email")).toBe(false);
    expect(tagMatches("my/email", "email")).toBe(false);
    expect(tagMatches(MAIL, MAIL)).toBe(true);

    // サーバーの一覧
    const s = new MemoStore(new Store(":memory:").db);
    s.create({ title: "親", tags: ["email"] }, "app", 1000);
    s.create({ title: "子", tags: [MAIL] }, "app", 2000);
    s.create({ title: "似た名前", tags: ["email2", "my/email"] }, "app", 3000);
    expect(s.list({ tag: "email" }).memos.map((m) => m.title).sort()).toEqual(["子", "親"]);
    expect(s.list({ tag: MAIL }).memos.map((m) => m.title)).toEqual(["子"]);
    expect(s.list({ tag: "100%_" }).memos).toEqual([]);

    // 端末の一覧
    const memo = (id: number, tags: string[]): Memo => ({ id, title: `m${id}`, body: "b", project: null, tags, parentId: null, author: "app", createdAt: 1, updatedAt: id, archivedAt: null });
    const local = [memo(1, ["email"]), memo(2, [MAIL]), memo(3, ["email2"])];
    expect(localList(local, { tag: "email" }).memos.map((m) => m.id).sort()).toEqual([1, 2]);
  });
});
