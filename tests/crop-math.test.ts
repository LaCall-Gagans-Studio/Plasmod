import { describe, expect, test } from "bun:test";
import { ZOOM_MAX, clampCrop, initialCrop, sourceRect, zoomAt } from "../src/web/crop-math";

const V = 280;

describe("顔の切り抜き", () => {
  test("最初は短い辺いっぱいで、真ん中を切り抜く", () => {
    const s = initialCrop(1600, 900, V);
    expect(s.z).toBe(1);
    expect(s.y).toBeCloseTo(0);
    const r = sourceRect(s, 1600, 900, V);
    expect(r.size).toBeCloseTo(900);
    expect(r.sx).toBeCloseTo(350);
    expect(r.sy).toBeCloseTo(0);
  });

  test("動かしすぎても枠に隙間が出ない（端で止まる）", () => {
    const s = clampCrop({ x: 500, y: -9999, z: 1 }, 1600, 900, V);
    expect(s.x).toBe(0);
    expect(s.y).toBeCloseTo(0);
    const r = sourceRect(clampCrop({ x: -99999, y: 0, z: 1 }, 1600, 900, V), 1600, 900, V);
    expect(r.sx + r.size).toBeCloseTo(1600);
  });

  test("拡大は 1〜上限に収まり、つまんだ点は動かない", () => {
    expect(clampCrop({ x: 0, y: 0, z: 0.2 }, 800, 800, V).z).toBe(1);
    expect(clampCrop({ x: 0, y: 0, z: 99 }, 800, 800, V).z).toBe(ZOOM_MAX);
    const s0 = initialCrop(800, 800, V);
    const s1 = zoomAt(s0, 2, 140, 140, 800, 800, V);
    const r = sourceRect(s1, 800, 800, V);
    expect(r.size).toBeCloseTo(400);
    expect(r.sx).toBeCloseTo(200); // 真ん中でつまむと、真ん中の 400px 四方
    expect(r.sy).toBeCloseTo(200);
  });

  test("左上でつまんで拡大すると左上を切り抜く", () => {
    const s = zoomAt(initialCrop(800, 800, V), 4, 0, 0, 800, 800, V);
    const r = sourceRect(s, 800, 800, V);
    expect(r.sx).toBeCloseTo(0);
    expect(r.sy).toBeCloseTo(0);
    expect(r.size).toBeCloseTo(200);
  });

  test("縦長の画像は横いっぱい、上下に動かせる", () => {
    const s = clampCrop({ ...initialCrop(600, 1200, V), y: -1e9 }, 600, 1200, V);
    const r = sourceRect(s, 600, 1200, V);
    expect(r.size).toBeCloseTo(600);
    expect(r.sy + r.size).toBeCloseTo(1200);
  });
});
