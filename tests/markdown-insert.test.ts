import { describe, expect, test } from "bun:test";
import { type MdKind, markdownEdit } from "../src/web/live-preview";

/** 編集を当てた結果。カーソル（選択）の位置に | を入れて返す */
function apply(doc: string, from: number, to: number, kind: MdKind) {
  const e = markdownEdit(doc, from, to, kind);
  const out = doc.slice(0, e.from) + e.insert + doc.slice(e.to);
  const a = e.anchor;
  const h = e.head ?? a;
  return h === a ? `${out.slice(0, a)}|${out.slice(a)}` : `${out.slice(0, a)}[${out.slice(a, h)}]${out.slice(h)}`;
}

describe("右下ボタンの Markdown 差し込み", () => {
  test("空の行にはリストの印だけ置く", () => {
    expect(apply("", 0, 0, "list")).toBe("- |");
    expect(apply("a\n\nb", 2, 2, "check")).toBe("a\n- [ ] |\nb");
    expect(apply("a\n", 2, 2, "ol")).toBe("a\n1. |");
  });

  test("文のある行は、その行をその形に変える（ほかの印は置き換える）", () => {
    expect(apply("買い物", 1, 1, "list")).toBe("- 買|い物");
    expect(apply("- 買い物", 8, 8, "check")).toBe("- [ ] 買い物|");
    expect(apply("  - [x] 済み", 10, 10, "list")).toBe("  - 済み|");
    expect(apply("メモ", 2, 2, "heading")).toBe("## メモ|");
  });

  test("同じ形の行で押すと、下に次の項目を始める（番号は続き）", () => {
    expect(apply("- a\nb", 1, 1, "list")).toBe("- a\n- |\nb");
    expect(apply("2. a", 4, 4, "ol")).toBe("2. a\n3. |");
    expect(apply("  - [ ] a", 9, 9, "check")).toBe("  - [ ] a\n  - [ ] |");
  });

  test("何行か選ぶと、文のある行を全部その形にする", () => {
    expect(apply("a\n\nb\n- c", 0, 8, "ol")).toBe("1. a\n\n2. b\n3. c|");
    expect(apply("a\nb", 0, 3, "quote")).toBe("> a\n> b|");
  });

  test("コードブロックは前後に改行を足し、選んだ文字を囲む", () => {
    expect(apply("", 0, 0, "code")).toBe("```\n|\n```");
    expect(apply("abc", 1, 2, "code")).toBe("a\n```\nb|\n```\nc");
  });

  test("区切り線は文の行のすぐ下にしない（見出しにならないよう空の行をはさむ）", () => {
    expect(apply("", 0, 0, "hr")).toBe("---\n|");
    expect(apply("abc", 3, 3, "hr")).toBe("abc\n\n---\n|");
    expect(apply("abc\n", 4, 4, "hr")).toBe("abc\n\n---\n|");
    expect(apply("abc\n\n", 5, 5, "hr")).toBe("abc\n\n---\n|");
  });

  test("表は2列の型を入れ、最初のマスを選ぶ", () => {
    expect(apply("x", 1, 1, "table")).toBe("x\n| [項目] | 項目 |\n| --- | --- |\n|  |  |");
  });
});
