import { describe, expect, test } from "bun:test";
import type { HermesMessage } from "../src/shared/types";
import { hiddenSteps, liveStepsIndex, STEPS_FOLDED, STEPS_LIVE_MAX } from "../src/web/session-data";

const user = (text = "やって"): HermesMessage => ({ role: "user", text });
const ai = (text = "できた"): HermesMessage => ({ role: "assistant", text });
const steps = (n: number): HermesMessage => ({ role: "steps", text: "", steps: Array.from({ length: n }, (_, i) => `手順${i}`) });
const notice = (): HermesMessage => ({ role: "user", text: "担当の結果", notice: true });

describe("liveStepsIndex（最新の作業の塊）", () => {
  test("最後が途中経過ならそれが最新の塊", () => {
    expect(liveStepsIndex([user(), steps(5)])).toBe(1);
  });
  test("AI が返事をしたら最新の塊は無い（畳む）", () => {
    expect(liveStepsIndex([user(), steps(5), ai()])).toBe(-1);
  });
  test("ユーザーが発言したら最新の塊は無い（畳む）", () => {
    expect(liveStepsIndex([user(), steps(5), user("次")])).toBe(-1);
  });
  test("前のターンの塊は畳み、最後の塊だけが最新", () => {
    expect(liveStepsIndex([user(), steps(4), ai(), user(), steps(2)])).toBe(4);
  });
  test("システム通知は塊を閉じない", () => {
    expect(liveStepsIndex([user(), steps(5), notice()])).toBe(1);
  });
  test("途中経過が無ければ -1", () => {
    expect(liveStepsIndex([])).toBe(-1);
    expect(liveStepsIndex([user(), ai()])).toBe(-1);
  });
});

describe("hiddenSteps（隠す古い行の数）", () => {
  test("畳んだ塊は最後の3行だけ出す", () => {
    expect(hiddenSteps(10, false, false)).toBe(10 - STEPS_FOLDED);
    expect(hiddenSteps(2, false, false)).toBe(0);
  });
  test("最新の塊は上限まで全部積み重ねる", () => {
    expect(hiddenSteps(10, true, false)).toBe(0);
    expect(hiddenSteps(STEPS_LIVE_MAX, true, false)).toBe(0);
  });
  test("最新の塊でも上限を超えた古い分は畳む", () => {
    expect(hiddenSteps(STEPS_LIVE_MAX + 25, true, false)).toBe(25);
  });
  test("押して開いたら全部出す", () => {
    expect(hiddenSteps(100, false, true)).toBe(0);
    expect(hiddenSteps(100, true, true)).toBe(0);
  });
});
