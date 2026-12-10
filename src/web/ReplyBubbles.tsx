// 返事バブル: 開いていないセッションにエージェントが返事をしたら、画面の上に浮かべて知らせる。
// 左から滑り込んで少し浮き上がる。押すとそのセッションへ、右へなぞると流す。複数は重ねて、最新が一番上。
// 重なりは transform と opacity だけで動かす（ぼかし・影の再計算を毎フレーム起こさない）
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as RPointerEvent } from "react";
import type { Snapshot } from "../shared/types";
import { t } from "./i18n";
import { dismissAllBubbles, dismissBubble, dismissSession, currentBubbles, syncApprovals, dragOffset, hrefOf, sessionOfHash, subscribeBubbles, swipeOutcome, type Bubble } from "./reply-bubbles";
import { haptic } from "./touch";
import { Avatar, ago, profileOf } from "./ui";

/** カード1枚の高さ・開いたときの間・重ねたときにのぞかせる幅（px） */
const H = 76;
const GAP = 8;
const PEEK = 9;
/** 重ねたときにのぞかせる枚数と、開いたときに出す枚数の上限 */
const PEEK_COUNT = 2;
const OPEN_MAX = 6;
/** 流れ出る・戻る動きの長さ（ms） */
const EXIT_MS = 260;

/** APK で、返事・承認依頼が Android のバブル（ほかのアプリの上に浮かぶ丸）で来る端末か。そうならアプリ内の上の知らせは出さない */
export function nativeBubblesOn(): boolean {
  try {
    return !!(window as unknown as { PlasmodNative?: { bubblesOn?: () => boolean } }).PlasmodNative?.bubblesOn?.();
  } catch {
    return false;
  }
}

export function ReplyBubbles({ snap, hash }: { snap: Snapshot | null; hash: string }) {
  const list = useSyncExternalStore(subscribeBubbles, currentBubbles);
  const [expanded, setExpanded] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [, tick] = useState(0);

  // 承認依頼も知らせる（新しく来たもの。答えて無くなったら消す）
  const cards = snap?.cards;
  useEffect(() => {
    if (cards) syncApprovals(cards);
  }, [cards]);

  // いま開いたセッションのバブルは、見たので消す
  useEffect(() => {
    const open = sessionOfHash(hash);
    if (open) dismissSession(open.agent, open.id);
  }, [hash, list.length]);

  // 「今」「3分前」を保つ
  useEffect(() => {
    if (!list.length) return;
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [list.length > 0]);

  // 1枚だけになったら畳む
  useEffect(() => {
    if (list.length < 2) setExpanded(false);
    if (!list.length) setSweeping(false);
  }, [list.length]);

  // Android のバブルで来る端末では、同じ知らせを二重に出さない
  if (!list.length || nativeBubblesOn()) return null;
  const n = list.length;
  const shown = expanded ? Math.min(n, OPEN_MAX) : Math.min(n, PEEK_COUNT + 1);
  const stackH = expanded ? shown * (H + GAP) - GAP : H + (shown - 1) * PEEK;

  const sweep = () => {
    if (sweeping) return;
    setSweeping(true);
    haptic("tap");
    setTimeout(dismissAllBubbles, Math.min(n, OPEN_MAX) * 45 + EXIT_MS);
  };

  return (
    <div role="region" aria-label={t("エージェントからの返事")} aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[calc(max(env(safe-area-inset-top),8px)+4px)] z-[65] flex justify-center px-3">
      <div className="relative w-full max-w-[420px]" style={{ height: stackH + (n > 1 ? 34 : 0), transition: "height 360ms var(--ease-out)" }}>
        {list.map((b, i) => (
          <BubbleCard
            key={b.key}
            b={b}
            snap={snap}
            index={i}
            total={n}
            expanded={expanded}
            sweepDelay={sweeping ? Math.min(i, OPEN_MAX) * 45 : null}
          />
        ))}
        {n > 1 && (
          <div className="absolute inset-x-0 flex items-center justify-between px-1" style={{ top: stackH + 8 }}>
            <button
              onClick={() => setExpanded((x) => !x)}
              aria-expanded={expanded}
              className="pointer-events-auto flex h-[26px] items-center gap-1 rounded-pill bg-ink px-2.5 text-[11.5px] font-semibold text-paper shadow-md"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ transform: expanded ? "rotate(180deg)" : "none", transition: "transform 240ms var(--ease-out)" }}>
                <path d="m6 9 6 6 6-6" />
              </svg>
              {expanded ? t("たたむ") : `${t("ほか")} ${n - 1} ${t("件")}`}
            </button>
            {expanded && (
              <button onClick={sweep} className="gh-bubble-fade pointer-events-auto flex h-[26px] items-center rounded-pill border border-line-2 bg-panel px-2.5 text-[11.5px] font-semibold text-ink-2 shadow-md">
                {t("すべて流す")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function BubbleCard({ b, snap, index, total, expanded, sweepDelay }: { b: Bubble; snap: Snapshot | null; index: number; total: number; expanded: boolean; sweepDelay: number | null }) {
  const p = profileOf(snap?.agents ?? [], b.agent);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [exit, setExit] = useState<null | "right" | "open">(null);
  const start = useRef<{ x: number; y: number; t: number; id: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const leave = (how: "right" | "open", after: () => void) => {
    if (exit) return;
    setExit(how);
    timer.current = setTimeout(after, EXIT_MS);
  };

  // 「すべて流す」: 上から順に、少しずつずらして右へ
  useEffect(() => {
    if (sweepDelay === null) return;
    const id = setTimeout(() => setExit("right"), sweepDelay);
    return () => clearTimeout(id);
  }, [sweepDelay]);

  const open = () => {
    haptic("tap");
    leave("open", () => dismissBubble(b.key));
    location.hash = hrefOf(b);
  };
  const dismiss = () => {
    haptic("tap");
    leave("right", () => dismissBubble(b.key));
  };

  const interactive = expanded || index === 0;
  const peeking = !expanded && index > 0;
  const visible = expanded ? index < OPEN_MAX : index <= PEEK_COUNT;

  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (!interactive || exit || (e.pointerType === "mouse" && e.button !== 0)) return;
    start.current = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 合成のイベントなど。なぞれないだけ */
    }
  };
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s) return;
    const mx = e.clientX - s.x;
    if (!dragging && Math.abs(mx) < 4) return;
    setDragging(true);
    setDx(dragOffset(mx));
  };
  const onUp = (e: RPointerEvent<HTMLDivElement>) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const mx = e.clientX - s.x;
    const my = e.clientY - s.y;
    setDragging(false);
    const r = swipeOutcome(mx, my, performance.now() - s.t);
    if (r === "dismiss") dismiss();
    else if (r === "open") open();
    setDx(0);
  };
  const onCancel = () => {
    start.current = null;
    setDragging(false);
    setDx(0);
  };

  // 重ね方: 畳んでいるときは下にずらして少し縮め、開いたときは縦に並べる
  const y = expanded ? index * (H + GAP) : Math.min(index, PEEK_COUNT) * PEEK;
  const scale = expanded ? 1 : 1 - Math.min(index, PEEK_COUNT) * 0.05;
  const fade = !visible ? 0 : peeking ? 1 - index * 0.14 : 1;

  // 流れ出る動き: 右へ滑って薄くなる。押して開くときは、少し縮んで消える
  const slide = exit === "right" ? "translate3d(118%, 0, 0)" : `translate3d(${dx}px, 0, 0)`;
  const inner = exit === "open" ? "scale(0.96)" : "none";
  const innerOpacity = exit ? 0 : dragging ? Math.max(0.35, 1 - Math.max(0, dx) / 280) : 1;

  return (
    <div
      className="absolute inset-x-0 top-0"
      style={{
        height: H,
        zIndex: total - index,
        transform: `translate3d(0, ${y}px, 0) scale(${scale})`,
        transformOrigin: "50% 0",
        opacity: fade,
        pointerEvents: "none",
        transition: "transform 420ms var(--ease-out), opacity 260ms ease-out",
      }}
    >
      <div
        style={{
          height: "100%",
          transform: slide,
          transition: dragging ? "none" : `transform ${EXIT_MS}ms var(--ease-out)`,
        }}
      >
        <div
          key={b.uid}
          role="button"
          tabIndex={interactive ? 0 : -1}
          aria-label={`${p.name}: ${b.text}`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              open();
            } else if (e.key === "Delete" || e.key === "Backspace" || e.key === "Escape") dismiss();
          }}
          data-noswipe="1"
          className="gh-bubble group relative h-full select-none overflow-hidden rounded-2xl border border-line bg-panel text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink"
          style={{
            touchAction: "pan-y",
            cursor: interactive ? "pointer" : "default",
            pointerEvents: interactive && visible ? "auto" : "none",
            opacity: innerOpacity,
            transform: inner,
            ["--bubble-accent" as string]: p.color,
            transition: dragging ? "none" : "opacity 200ms ease-out, transform 200ms var(--ease-out)",
          }}
        >
          <span aria-hidden className="absolute inset-y-2.5 left-0 w-[3px] rounded-r-full" style={{ background: p.color }} />
          <span aria-hidden className="gh-bubble-sheen pointer-events-none absolute inset-0" />
          <div className="flex h-full items-center gap-3 pl-4 pr-3">
            <Avatar p={p} size={40} nod={b.uid} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="min-w-0 truncate text-[12.5px] font-bold">{p.name}</span>
                {b.approval && <span className="flex-none rounded-pill bg-orange-soft px-1.5 text-[10.5px] font-semibold text-orange-ink">{t("承認待ち")}</span>}
                <span className="flex-none text-[11px] text-mute">{ago(b.at)}</span>
              </div>
              <div className="line-clamp-2 text-[13px] leading-[1.4] text-ink-2">{b.text}</div>
            </div>
            <button
              aria-label={t("流す")}
              tabIndex={-1}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                dismiss();
              }}
              className="flex size-6 flex-none items-center justify-center rounded-full text-mute opacity-0 transition-opacity hover:bg-chip hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
