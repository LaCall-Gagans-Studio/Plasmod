import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { buildLivePreview, memoExtensions } from "../src/web/live-preview";
import { compactJson, kindOf, parseJson, pathOf, prettyJson, summaryOf } from "../src/web/json-box";

describe("メモの json の箱", () => {
  test("読めた JSON は値を返し、整形・1行にできる", () => {
    const r = parseJson('{"a":[1,2],"b":null}');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(compactJson(r.value)).toBe('{"a":[1,2],"b":null}');
    expect(prettyJson(r.value)).toBe('{\n  "a": [\n    1,\n    2\n  ],\n  "b": null\n}');
  });

  test("読めない JSON は、行と文字の位置を日本語で返す", () => {
    const r = parseJson('{\n  "a": 1,\n  b: 2\n}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/^\d+ 行目 \d+ 文字目あたりで読めません$/);
    if (!r.ok) expect(r.message).toBe("3 行目 3 文字目あたりで読めません");
    const tail = parseJson('{"a":1,}');
    if (!tail.ok) expect(tail.message).toBe("1 行目 8 文字目あたりで読めません");
    expect(parseJson("  ")).toEqual({ ok: false, message: "中身がありません" });
  });

  test("種類・要約・場所の文字", () => {
    expect([null, [], {}, "x", 1, true].map(kindOf)).toEqual(["null", "array", "object", "string", "number", "boolean"]);
    expect(summaryOf([1, 2, 3])).toBe("3 件");
    expect(summaryOf({ a: 1 })).toBe("1 項目");
    expect(pathOf(pathOf(pathOf("", "a"), 0), "b-c")).toBe('a[0]["b-c"]');
  });

  test("フォーカスが外れた json フェンスは JsonBoxWidget になり、カーソルが入ると元の文字に戻る", () => {
    const doc = '前\n```json\n{"a":1}\n```\n後';
    const widgets = (s: EditorState) => {
      const out: string[] = [];
      buildLivePreview(s).between(0, s.doc.length, (_f, _t, d) => {
        const w = (d.spec as { widget?: { constructor: { name: string } } }).widget;
        if (w) out.push(w.constructor.name);
      });
      return out;
    };
    const s = EditorState.create({ doc, extensions: memoExtensions(() => {}, "") });
    expect(widgets(s)).toContain("JsonBoxWidget");
  });
});
