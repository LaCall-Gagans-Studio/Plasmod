// チーム旗の純関数（色の組合せ・模様の復元）のテスト
import { describe, expect, test } from "bun:test";
import { defaultPattern, defaultSub, flagColors, flagPatternOf, mixHex } from "../src/web/team-flag";

describe("チーム旗", () => {
  test("mixHex は2色を混ぜる", () => {
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixHex("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixHex("#000000", "#ffffff", 1)).toBe("#ffffff");
  });

  test("defaultSub はメインと明暗がはっきり分かれ、同じ色相を保つ", () => {
    const sub = defaultSub("#8fb8ff"); // 明るい青
    const dark = defaultSub("#1a2b4c"); // 暗い青
    // 明るいメインのサブは暗く（青の成分が最小）、暗いメインのサブは明るい（青が最大）
    expect(Number.parseInt(sub.slice(5), 16)).toBeLessThan(128);
    expect(Number.parseInt(dark.slice(5), 16)).toBeGreaterThan(200);
    // 同じ色相（青）を保つ: 青が最も強いチャンネル
    expect(sub.slice(5, 7) >= sub.slice(1, 3) && sub.slice(5, 7) >= sub.slice(3, 5)).toBe(true);
  });

  test("flagColors は color をメインに、subColor が無ければ既定のサブを使う", () => {
    const c = flagColors({ color: "#8FB8FF", flag: undefined });
    expect(c.main).toBe("#8fb8ff");
    expect(c.sub).toBe(defaultSub("#8fb8ff"));
  });

  test("flagColors は flag.subColor をサブに使う", () => {
    const c = flagColors({ color: "#8FB8FF", flag: { subColor: "#FF6B6B", pattern: "cross" } });
    expect(c.main).toBe("#8fb8ff");
    expect(c.sub).toBe("#ff6b6b");
  });

  test("不正な色は無視して既定に落とす", () => {
    const c = flagColors({ color: "javascript:alert(1)", flag: { subColor: "red" } });
    expect(c.main).toBe("#8fb8ff");
    expect(c.sub).toBe(defaultSub("#8fb8ff"));
  });

  test("flagPatternOf は未指定ならチームごとの既定の模様、未知の値は無地", () => {
    expect(defaultPattern("work")).toBe("split_v");
    expect(defaultPattern("watch")).not.toBe(defaultPattern("work"));
    expect(flagPatternOf(undefined, "work")).toBe(defaultPattern("work"));
    expect(flagPatternOf("cross")).toBe("cross");
    expect(flagPatternOf("attack")).toBe("solid");
  });
});
