// 色を選ぶ部品。ブラウザ純正の <input type="color"> は OS ごとに見た目がばらばらで野暮ったいので、
// 彩度・明度の四角＋色相のバー＋見本＋16進の入力を自前で描く。
// onChange(hex, final): 指でなぞっている間は final=false（見た目だけ変える）、離した・見本を押した・16進を確定したら final=true（保存してよい）
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Sheet, SheetCard } from "./sheet";

/** よく使う見本。最初の10色は既存の SWATCHES と同じ並び */
export const PICKER_SWATCHES = [
  "#8FB8FF", "#7FD8C6", "#9BD57F", "#F2C98A", "#E8A27C", "#F29CB7", "#C7A6F2", "#E86A5E", "#4A6CF7", "#2B2B30",
  "#F4F1EA", "#E9C46A", "#2A9D8F", "#264653", "#B5179E", "#7209B7", "#D62828", "#003049",
];

const HEX = /^#[0-9a-f]{6}$/i;

type Hsv = { h: number; s: number; v: number };

export function hexToHsv(hex: string): Hsv {
  const n = HEX.test(hex) ? hex : "#000000";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(n.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return "#" + [r, g, b].map((u) => Math.round((u + m) * 255).toString(16).padStart(2, "0")).join("");
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));

/** 指やマウスでなぞる面。なぞっている間は onMove、離したら onEnd */
function useDrag(onMove: (x: number, y: number) => void, onEnd: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const at = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    onMove(clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height));
  };
  return {
    ref,
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      dragging.current = true;
      // 枠の外までなぞっても追えるように捕まえる（捕まえられない環境でも動きは止めない）
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* 捕まえられないだけ */
      }
      at(e);
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => dragging.current && at(e),
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragging.current) return;
      dragging.current = false;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* 捕まえていなかった */
      }
      onEnd();
    },
    onPointerCancel: () => {
      if (dragging.current) onEnd();
      dragging.current = false;
    },
  };
}

/** 色を選ぶ面そのもの（シートの中などに置く） */
export function ColorPicker({ value, onChange, swatches = PICKER_SWATCHES }: { value: string; onChange: (hex: string, final: boolean) => void; swatches?: string[] }) {
  // 色相は灰色のとき失われるので、自分で持っておく
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const last = useRef(value.toLowerCase());
  useEffect(() => {
    if (value.toLowerCase() !== last.current) {
      last.current = value.toLowerCase();
      setHsv(hexToHsv(value));
    }
  }, [value]);
  const cur = useRef(hsv);
  cur.current = hsv;
  const emit = (next: Hsv, final: boolean) => {
    setHsv(next);
    cur.current = next;
    const hex = hsvToHex(next);
    last.current = hex;
    onChange(hex, final);
  };
  const sv = useDrag((x, y) => emit({ ...cur.current, s: x, v: 1 - y }, false), () => onChange(hsvToHex(cur.current), true));
  const hue = useDrag((x) => emit({ ...cur.current, h: Math.min(359.9, x * 360) }, false), () => onChange(hsvToHex(cur.current), true));
  const hex = hsvToHex(hsv);
  const [text, setText] = useState(hex);
  useEffect(() => setText(hex), [hex]);
  const commitText = () => {
    const t = text.trim().startsWith("#") ? text.trim() : `#${text.trim()}`;
    if (HEX.test(t)) emit(hexToHsv(t.toLowerCase()), true);
    else setText(hex);
  };
  const pure = hsvToHex({ h: hsv.h, s: 1, v: 1 });
  return (
    <div className="flex flex-col gap-3">
      <div
        {...sv}
        role="slider"
        aria-label="彩度と明るさ"
        aria-valuetext={hex}
        className="relative h-32 w-full touch-none cursor-crosshair overflow-hidden rounded-2xl"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})` }}
      >
        <span
          className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_1px_6px_rgba(0,0,0,0.45)]"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hex }}
        />
      </div>
      <div
        {...hue}
        role="slider"
        aria-label="色相"
        aria-valuenow={Math.round(hsv.h)}
        className="relative h-5 w-full touch-none cursor-pointer rounded-full"
        style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
      >
        <span
          className="pointer-events-none absolute top-1/2 size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_1px_6px_rgba(0,0,0,0.45)]"
          style={{ left: `${(hsv.h / 360) * 100}%`, background: pure }}
        />
      </div>
      <div className="grid grid-cols-9 gap-1.5 [&>button]:max-w-8 justify-items-center">
        {swatches.map((c) => {
          const on = c.toLowerCase() === hex;
          return (
            <button
              key={c}
              aria-label={c}
              aria-pressed={on}
              onClick={() => emit(hexToHsv(c.toLowerCase()), true)}
              className="aspect-square w-full rounded-full transition-transform active:scale-90"
              style={{ background: c, boxShadow: on ? `0 0 0 2px var(--color-panel), 0 0 0 4px ${c}` : "inset 0 0 0 1px rgba(0,0,0,0.12)" }}
            />
          );
        })}
      </div>
      <label className="flex items-center gap-2.5 rounded-xl bg-chip/70 px-3 py-2">
        <span className="size-7 flex-none rounded-lg shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]" style={{ background: hex }} aria-hidden="true" />
        <span className="text-[11px] font-semibold tracking-wider text-mute">HEX</span>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commitText}
          onKeyDown={(e) => e.key === "Enter" && commitText()}
          maxLength={7}
          spellCheck={false}
          aria-label="16進の色"
          className="min-w-0 flex-1 bg-transparent font-mono text-[14px] uppercase text-ink outline-none"
        />
      </label>
    </div>
  );
}

/** 色の丸を押すと、下から色選びのシートが開く。見た目だけの子（children）を渡すと、丸の代わりにそれを押す */
export function ColorButton({ value, onChange, label, className = "", children }: { value: string; onChange: (hex: string, final: boolean) => void; label: string; className?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={label} title={label} className={className || "size-9 flex-none rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)] transition-transform active:scale-95"} style={children ? undefined : { background: value }}>
        {children}
      </button>
      {open && (
        <Sheet label={label} onClose={() => setOpen(false)}>
          <SheetCard className="p-4">
            <div className="mb-3 flex items-center">
              <span className="text-[13px] font-bold text-ink">{label}</span>
              <button onClick={() => setOpen(false)} className="ml-auto min-h-9 rounded-pill bg-ink px-4 text-[12.5px] font-semibold text-paper">完了</button>
            </div>
            <ColorPicker value={value} onChange={onChange} />
          </SheetCard>
        </Sheet>
      )}
    </>
  );
}
