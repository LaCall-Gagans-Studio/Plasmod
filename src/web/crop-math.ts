/** 顔の画像を正方形に切り抜くときの計算（画面に依らない純粋な関数） */

/** 枠（一辺 view）に対する画像の置き方。x, y は画像の左上の位置、z は「枠いっぱい」を 1 とした拡大 */
export type CropState = { x: number; y: number; z: number };

export const ZOOM_MAX = 5;

/** 枠の一辺に対する、画像 1px あたりの画面上の大きさ */
export function pxScale(w: number, h: number, view: number, z: number): number {
  return (view / Math.min(w, h)) * z;
}

/** はみ出し・すき間が出ないように拡大と位置を収める（枠は常に画像で埋まる） */
export function clampCrop(s: CropState, w: number, h: number, view: number): CropState {
  const z = Math.min(ZOOM_MAX, Math.max(1, s.z));
  const k = pxScale(w, h, view, z);
  const x = Math.min(0, Math.max(view - w * k, s.x));
  const y = Math.min(0, Math.max(view - h * k, s.y));
  return { x, y, z };
}

/** 最初の置き方: 枠いっぱいで、画像の真ん中を枠の真ん中に */
export function initialCrop(w: number, h: number, view: number): CropState {
  const k = pxScale(w, h, view, 1);
  return { x: (view - w * k) / 2, y: (view - h * k) / 2, z: 1 };
}

/** 枠の中の点 (cx, cy) を動かさずに拡大を z にする（ピンチ・ホイール・スライダー） */
export function zoomAt(s: CropState, z: number, cx: number, cy: number, w: number, h: number, view: number): CropState {
  const k1 = pxScale(w, h, view, s.z);
  const k2 = pxScale(w, h, view, Math.min(ZOOM_MAX, Math.max(1, z)));
  const r = k2 / k1;
  return clampCrop({ x: cx - (cx - s.x) * r, y: cy - (cy - s.y) * r, z }, w, h, view);
}

/** 元の画像のどこを切り抜くか（drawImage の sx, sy, 一辺） */
export function sourceRect(s: CropState, w: number, h: number, view: number): { sx: number; sy: number; size: number } {
  const k = pxScale(w, h, view, s.z);
  const size = Math.min(view / k, w, h);
  const sx = Math.min(w - size, Math.max(0, -s.x / k));
  const sy = Math.min(h - size, Math.max(0, -s.y / k));
  return { sx, sy, size };
}
