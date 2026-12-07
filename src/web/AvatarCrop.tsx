import { type PointerEvent, type WheelEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Sheet, SheetCard } from "./sheet";
import { type CropState, ZOOM_MAX, clampCrop, initialCrop, pxScale, sourceRect, zoomAt } from "./crop-math";

const VIEW = 280; // 枠の一辺（画面上の px）
const OUT = 512; // 保存する画像の一辺

/** 切り抜いた部分を正方形の画像にする。WebP が作れない端末では PNG */
function cropToBlob(img: HTMLImageElement, s: CropState): Promise<Blob> {
  const { sx, sy, size } = sourceRect(s, img.naturalWidth, img.naturalHeight, VIEW);
  const out = Math.min(OUT, Math.round(size)) || OUT;
  const c = document.createElement("canvas");
  c.width = out;
  c.height = out;
  const g = c.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, sx, sy, size, size, 0, 0, out, out);
  const as = (type: string, q?: number) => new Promise<Blob | null>((res) => c.toBlob(res, type, q));
  return as("image/webp", 0.92).then(async (b) => {
    if (b && b.type === "image/webp") return b;
    const p = await as("image/png");
    if (!p) throw new Error("画像にできなかった");
    return p;
  });
}

/**
 * 顔の画像の、使う範囲を選ぶ。指1本（またはマウス）で動かし、2本でつまんで拡大。
 * 下のスライダー・ホイールでも拡大できる。丸の中が顔として出る
 */
export function AvatarCrop({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: (f: File) => void }) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [s, setS] = useState<CropState>({ x: 0, y: 0, z: 1 });
  const box = useRef<HTMLDivElement>(null);
  const ptrs = useRef(new Map<number, { x: number; y: number }>());

  useEffect(() => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      setImg(im);
      setS(initialCrop(im.naturalWidth, im.naturalHeight, VIEW));
    };
    im.onerror = () => setError("この画像は開けない");
    im.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const w = img?.naturalWidth ?? 1;
  const h = img?.naturalHeight ?? 1;
  const k = pxScale(w, h, VIEW, s.z);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: PointerEvent) => {
    ptrs.current.set(e.pointerId, local(e));
    try {
      e.currentTarget.setPointerCapture(e.pointerId); // 枠の外へ指が出ても追う
    } catch {
      /* 捕まえられない指でも動かせるように、先に登録してある */
    }
  };
  const onMove = (e: PointerEvent) => {
    const before = ptrs.current.get(e.pointerId);
    if (!before || !img) return;
    const now = local(e);
    const others = [...ptrs.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
    ptrs.current.set(e.pointerId, now);
    if (others.length === 0) {
      setS((c) => clampCrop({ ...c, x: c.x + now.x - before.x, y: c.y + now.y - before.y }, w, h, VIEW));
    } else {
      // 2本指: 指の間の距離の比で拡大し、指の真ん中の移動ぶん動かす
      const o = others[0];
      const d0 = Math.hypot(before.x - o.x, before.y - o.y) || 1;
      const d1 = Math.hypot(now.x - o.x, now.y - o.y) || 1;
      const m0 = { x: (before.x + o.x) / 2, y: (before.y + o.y) / 2 };
      const m1 = { x: (now.x + o.x) / 2, y: (now.y + o.y) / 2 };
      setS((c) => {
        const zoomed = zoomAt(c, c.z * (d1 / d0), m0.x, m0.y, w, h, VIEW);
        return clampCrop({ ...zoomed, x: zoomed.x + m1.x - m0.x, y: zoomed.y + m1.y - m0.y }, w, h, VIEW);
      });
    }
  };
  const onUp = (e: PointerEvent) => void ptrs.current.delete(e.pointerId);
  const onWheel = (e: WheelEvent) => {
    if (!img) return;
    const p = local(e);
    setS((c) => zoomAt(c, c.z * Math.exp(-e.deltaY / 400), p.x, p.y, w, h, VIEW));
  };

  const done = async () => {
    if (!img) return;
    setBusy(true);
    setError(null);
    try {
      const b = await cropToBlob(img, s);
      onDone(new File([b], b.type === "image/webp" ? "avatar.webp" : "avatar.png", { type: b.type }));
    } catch (x) {
      setError(String(x instanceof Error ? x.message : x));
      setBusy(false);
    }
  };

  // 設定の一覧のカード（overflow-hidden）の中で開くので、body に出す
  return createPortal(
    <Sheet label="顔の範囲を選ぶ" onClose={onCancel}>
      <SheetCard className="flex flex-col items-center gap-3 p-4">
        <span className="self-start text-[14px] font-bold text-ink">顔にする範囲を選ぶ</span>
        <div
          ref={box}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onWheel={onWheel}
          className="relative cursor-grab touch-none select-none overflow-hidden rounded-2xl bg-black active:cursor-grabbing"
          style={{ width: VIEW, height: VIEW }}
        >
          {img && (
            <img
              src={img.src}
              alt=""
              draggable={false}
              className="pointer-events-none absolute left-0 top-0 max-w-none origin-top-left"
              style={{ width: w * k, height: h * k, transform: `translate(${s.x}px, ${s.y}px)` }}
            />
          )}
          {/* 丸の外を暗くする。丸の中が顔として出る */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" />
        </div>
        <label className="flex w-full items-center gap-3 text-[12px] text-mute">
          <span aria-hidden="true">－</span>
          <input
            type="range"
            min={1}
            max={ZOOM_MAX}
            step={0.01}
            value={s.z}
            disabled={!img}
            aria-label="拡大"
            onChange={(e) => setS((c) => zoomAt(c, Number(e.target.value), VIEW / 2, VIEW / 2, w, h, VIEW))}
            className="flex-1 accent-[var(--color-ink)]"
          />
          <span aria-hidden="true">＋</span>
        </label>
        <span className="self-start text-[11.5px] text-mute">指で動かし、2本の指でつまんで拡大</span>
        {error && <div className="w-full rounded-xl bg-orange-soft px-3 py-2 text-xs text-orange-ink" role="alert">{error}</div>}
        <div className="flex w-full gap-2">
          <button onClick={onCancel} className="min-h-11 flex-1 rounded-xl bg-chip/70 text-[14px] font-medium text-ink">やめる</button>
          <button onClick={() => void done()} disabled={!img || busy} className="min-h-11 flex-1 rounded-xl bg-ink text-[14px] font-bold text-paper disabled:opacity-40">
            {busy ? "保存しています…" : "この範囲にする"}
          </button>
        </div>
      </SheetCard>
    </Sheet>,
    document.body,
  );
}
