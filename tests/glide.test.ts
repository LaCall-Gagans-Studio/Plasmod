import { describe, expect, test } from "bun:test";
import { glideEase, glideMs } from "../src/web/session-data";

describe("一番下へ流れる動き", () => {
  test("進み方は 0 から 1 へ単調に増え、両端で止まる", () => {
    expect(glideEase(0)).toBe(0);
    expect(glideEase(1)).toBe(1);
    expect(glideEase(0.5)).toBeCloseTo(0.5, 5);
    let prev = 0;
    for (let i = 1; i <= 20; i++) {
      const v = glideEase(i / 20);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(glideEase(-1)).toBe(0);
    expect(glideEase(2)).toBe(1);
  });
  test("出だしはゆっくり（序盤の進みは線形より小さい）", () => {
    expect(glideEase(0.1)).toBeLessThan(0.1);
    expect(glideEase(0.9)).toBeGreaterThan(0.9);
  });
  test("時間は近いと短く、遠くても 0.9 秒まで", () => {
    expect(glideMs(100)).toBe(380);
    expect(glideMs(0)).toBe(350);
    expect(glideMs(1_000_000)).toBe(900);
    expect(glideMs(5000)).toBeGreaterThan(glideMs(500));
  });
});
