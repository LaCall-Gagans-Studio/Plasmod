// 返事バブルの置き場。いま開いていないセッションにエージェントが返事をしたとき、画面の上に浮かべる。
// サーバーの /api/stream が流す reply イベントを受けて積む（最新が先頭）。画面は ReplyBubbles.tsx
import type { ReplyEvent } from "../shared/types";

export interface Bubble {
  /** 同じセッションの返事は1枚にまとめるための印（agent:session） */
  key: string;
  agent: string;
  session: string;
  /** バブルに出す、記号を外した本文 */
  text: string;
  at: number;
  /** 出るたび・差し替わるたびに変わる（出現の動きと、アバターのうなずきの合図） */
  uid: number;
}

/** 積んでおく上限。これより古いものは捨てる */
export const BUBBLE_MAX = 12;

/** バブルに出す本文の長さの上限（2行で収まる程度） */
const PREVIEW_MAX = 120;

/** Markdown の印を外し、空行・コードの囲みを飛ばして、2行ぶんの素の文にする */
export function previewOf(text: string): string {
  let fence = false;
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence || !line || /^([-*_]\s*){3,}$/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue;
    out.push(
      line
        .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)+/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/(\*\*|__|`)/g, "")
        .trim(),
    );
    if (out.join(" ").length >= PREVIEW_MAX) break;
  }
  const s = out.filter(Boolean).join(" ");
  return s.length > PREVIEW_MAX ? `${s.slice(0, PREVIEW_MAX - 1)}…` : s;
}

/** #/session/<agent>/<id> を開いていれば、その agent と id */
export function sessionOfHash(hash: string): { agent: string; id: string } | null {
  const m = hash.match(/^#\/session\/([a-z0-9_-]+)\/(.+)$/);
  if (!m) return null;
  try {
    return { agent: m[1], id: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
}

export const bubbleKey = (agent: string, session: string) => `${agent}:${session}`;

let list: Bubble[] = [];
let uid = 1;
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};

export const subscribeBubbles = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const currentBubbles = () => list;

/** トップ画面の小窓（SessionPanel）で開いているセッション。全画面（hash）ではなくても「見ている」ので、その返事は積まない */
let panelOpen: { agent: string; id: string } | null = null;

/** 小窓で開いているセッションを知らせる（閉じた・別の画面に移ったら null）。開いたセッションのバブルは見たので流す */
export function setPanelSession(s: { agent: string; id: string } | null) {
  if (panelOpen?.agent === s?.agent && panelOpen?.id === s?.id) return;
  panelOpen = s;
  if (s) dismissSession(s.agent, s.id);
}

/**
 * 返事を積む。見ているセッション（hash の全画面・トップ画面の小窓）の返事・本文が空の返事は積まない。
 * 同じセッションのバブルが残っていれば、それを最新の返事に差し替えて先頭へ
 */
export function pushReply(e: ReplyEvent, hash: string = typeof location === "undefined" ? "" : location.hash): Bubble | null {
  const open = sessionOfHash(hash);
  if (open && open.agent === e.agent && open.id === e.session) return null;
  if (panelOpen && panelOpen.agent === e.agent && panelOpen.id === e.session) return null;
  const text = previewOf(e.text);
  if (!text) return null;
  const key = bubbleKey(e.agent, e.session);
  const b: Bubble = { key, agent: e.agent, session: e.session, text, at: e.at, uid: uid++ };
  list = [b, ...list.filter((x) => x.key !== key)].slice(0, BUBBLE_MAX);
  emit();
  return b;
}

/** 1枚流す */
export function dismissBubble(key: string) {
  const next = list.filter((b) => b.key !== key);
  if (next.length === list.length) return;
  list = next;
  emit();
}

/** 全部流す */
export function dismissAllBubbles() {
  if (!list.length) return;
  list = [];
  emit();
}

/** そのセッションを開いた（見た）ので、バブルを消す */
export function dismissSession(agent: string, session: string) {
  dismissBubble(bubbleKey(agent, session));
}

/** テスト用 */
export function resetBubbles() {
  panelOpen = null;
  list = [];
  uid = 1;
  emit();
}

/** バブルの開き先 */
export const hrefOf = (b: Pick<Bubble, "agent" | "session">) => `#/session/${b.agent}/${encodeURIComponent(b.session)}`;

// ---- スワイプの判定（純関数） ----

/** 右へ流す距離（px）。これを超えるか、短くても勢いがあれば流す */
export const DISMISS_DX = 90;
const DISMISS_NEAR = 36;
const DISMISS_SPEED = 0.45;
/** タップとみなす動きの大きさ（px）・長さ（ms） */
export const TAP_MOVE = 6;
export const TAP_MS = 600;

/** 指を離したときの結末。dx は右が正、ms は触っていた時間 */
export function swipeOutcome(dx: number, dy: number, ms: number): "dismiss" | "open" | "back" {
  const speed = ms > 0 ? dx / ms : 0;
  if (dx >= DISMISS_DX || (dx >= DISMISS_NEAR && speed >= DISMISS_SPEED)) return "dismiss";
  if (Math.hypot(dx, dy) <= TAP_MOVE && ms <= TAP_MS) return "open";
  return "back";
}

/** 指に付いてくる量。右は素直に、左は引っぱるほど重くする */
export const dragOffset = (dx: number) => (dx >= 0 ? dx : -Math.sqrt(-dx) * 2.2);
