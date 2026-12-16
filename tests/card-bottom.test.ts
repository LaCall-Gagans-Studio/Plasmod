import { describe, expect, test } from "bun:test";
import { splitOptions } from "../src/web/CardView";
import { normalizeChoices, choiceId, choiceIndex } from "../src/shared/choices";
import type { CardOption } from "../src/shared/types";

const o = (id: string, tone: CardOption["tone"] = "default"): CardOption => ({ id, label: id, tone });

describe("カードの下の1列", () => {
  test("あとで・完了・不要の順に並べ、完了が中央。ほかは上に残る", () => {
    const { main, bottom } = splitOptions([o("choice-1"), o("dismiss", "quiet"), o("later", "quiet"), o("choice-2"), o("ok", "muted")]);
    expect(main.map((x) => x.id)).toEqual(["choice-1", "choice-2"]);
    expect(bottom.map((x) => x.id)).toEqual(["later", "ok", "dismiss"]);
  });
  test("レビューの完了（complete）・メモの完了（done）・仕分けの不要（archive）も下の列に入る", () => {
    expect(splitOptions([o("complete"), o("changes"), o("later"), o("dismiss")]).bottom.map((x) => x.id)).toEqual(["later", "complete", "dismiss"]);
    expect(splitOptions([o("done"), o("later")]).bottom.map((x) => x.id)).toEqual(["later", "done"]);
    expect(splitOptions([o("later"), o("archive")]).bottom.map((x) => x.id)).toEqual(["later", "archive"]);
    expect(splitOptions([o("allow"), o("deny"), o("later")]).main.map((x) => x.id)).toEqual(["allow", "deny"]);
  });
});

describe("カードの選択肢の整え方", () => {
  test("3つまで・空と重複は捨てる・指示が無ければラベルが指示", () => {
    const r = normalizeChoices(["A", { label: " B ", instruction: "b" }, { label: "" }, "A", "C", "D"]);
    expect(r).toEqual([{ label: "A", instruction: "A" }, { label: "B", instruction: "b" }, { label: "C", instruction: "C" }]);
    expect(normalizeChoices("x")).toEqual([]);
    expect(normalizeChoices({ label: "x" })).toEqual([]);
  });
  test("id の往復。範囲外は -1", () => {
    expect([0, 1, 2].map((i) => choiceIndex(choiceId(i)))).toEqual([0, 1, 2]);
    expect(choiceIndex("choice-4")).toBe(-1);
    expect(choiceIndex("mine")).toBe(-1);
  });
});
