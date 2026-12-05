// チーム旗の純関数（色の組合せ・模様の復元）のテスト
import { describe, expect, test } from "bun:test";
import { flagColors, flagPatternOf, mixHex } from "../src/web/team-flag";

describe("チーム旗", () => {
  test("mixHex は2色を混ぜる", () => {
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixHex("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixHex("#000000", "#ffffff", 1)).toBe("#ffffff");
  });

  test("flagColors は color をメインに、subColor が無ければ暗くした色をサブにする", () => {
    const c = flagColors({ color: "#8FB8FF", flag: undefined });
    expect(c.main).toBe("#8fb8ff");
    expect(c.sub).toBe(mixHex("#8fb8ff", "#000000", 0.32));
  });

  test("flagColors は flag.subColor をサブに使う", () => {
    const c = flagColors({ color: "#8FB8FF", flag: { subColor: "#FF6B6B", pattern: "cross" } });
    expect(c.main).toBe("#8fb8ff");
    expect(c.sub).toBe("#ff6b6b");
  });

  test("不正な色は無視して既定に落とす", () => {
    const c = flagColors({ color: "javascript:alert(1)", flag: { subColor: "red" } });
    expect(c.main).toBe("#8fb8ff");
    expect(c.sub).toBe(mixHex("#8fb8ff", "#000000", 0.32));
  });

  test("flagPatternOf は未知の値を無地に落とす", () => {
    expect(flagPatternOf("cross")).toBe("cross");
    expect(flagPatternOf(undefined)).toBe("solid");
    expect(flagPatternOf("attack")).toBe("solid");
  });
});
