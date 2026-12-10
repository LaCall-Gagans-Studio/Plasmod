// セッションの切り替え（右端の縦3点）。どの画面でも出しておく。
// 1回押す: 1つ前に開いていたセッションへ戻る（Alt+Tab のように2つを行き来できる）
// 長押し: 中央に直近5件を出す。指を離さずに行の上まで動かして離すと、そのセッションへ飛ぶ。なぞって行の外で離すとやめる
//   長押ししてその場で離したときは開いたままにし、押して選べる（外を押す・Escape で閉じる）
//   その下に、直近に開いたタスク・メモを小さな札で出す（同じく、上で離すとそこへ飛ぶ）。横に新しいメモ・タスクを作るボタン
import { useEffect, useRef, useState } from "react";
import type { SessionInfo, Snapshot } from "../shared/types";
import { memoSync } from "./memo-db";
import { createTask, taskSync } from "./task-db";
import { cachedLastLine, cachedSessions, loadAllSessionsOnce, loadLastLine, recall, remember, sessionKey, useAgents } from "./session-data";
import { haptic, toast } from "./touch";
import { ago, Avatar, Icon, profileOf } from "./ui";
import { t } from "./i18n";

/** 一覧に出す数 */
export const SWITCH_COUNT = 5;
/** 長押しと決める時間（ふつうの長押しより短め。ここは押すと動く場所なので待たせない） */
const HOLD_MS = 300;
/** これより動いたら「押した」ではない（長押しが決まる前） */
const SLOP_PX = 10;
/** 長押しを離した直後、この間に届いた覆いの click は「離した」ものとみなして閉じない */
const LIFT_GUARD_MS = 400;
/** 開いたセッションの順（新しいものが先）。端末に覚える */
const TRAIL = "gh-session-trail";
const TRAIL_MAX = 20;

/** 今の画面が開いているセッション（agent:id）。新しいセッション・セッション以外の画面は null */
export function sessionOfHash(hash: string): string | null {
  const m = hash.match(/^#\/session\/([a-z0-9_-]+)\/(.+)$/);
  if (!m) return null;
  const id = decodeURIComponent(m[2]);
  return id === "new" ? null : `${m[1]}:${id}`;
}

/** 開いたセッションを先頭に積む（同じものは前の位置から外す） */
export function pushTrail(trail: string[], key: string, max = TRAIL_MAX): string[] {
  return [key, ...trail.filter((k) => k !== key)].slice(0, max);
}

/** 1回押したときの行き先。セッションを開いているならその1つ前、ほかの画面なら最後に開いたセッション */
export function previousOf(trail: string[], current: string | null): string | null {
  return trail.find((k) => k !== current) ?? null;
}

/** 長押しで出す直近の数件。動作中・承認待ちを先に、あとは新しい順。今開いているものと cron の回は省く */
export function recentSessions(list: SessionInfo[], current: string | null, n = SWITCH_COUNT): SessionInfo[] {
  const busy = (s: SessionInfo) => (s.working || s.waiting ? 1 : 0);
  return list
    .filter((s) => !s.cron && sessionKey(s) !== current)
    .sort((a, b) => busy(b) - busy(a) || b.last - a.last)
    .slice(0, n);
}

function readTrail(name = TRAIL): string[] {
  try {
    const v = JSON.parse(recall(name) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const hrefOf = (key: string) => {
  const i = key.indexOf(":");
  return `#/session/${key.slice(0, i)}/${encodeURIComponent(key.slice(i + 1))}`;
};

/** 開いたタスク・メモの順（新しいものが先）。「@memo:12」「@todo:5」の形。端末に覚える */
const PLACE_TRAIL = "gh-place-trail";
/** マス目に出す数（2列×2段。1行ずつの小さな札にして、画面を取りすぎない） */
export const PLACE_COUNT = 4;

/** 今の画面が開いているタスク・メモ（@memo:12 / @todo:5）。新規・まだ送っていないもの（負の id）・ほかの画面は null */
export function placeOfHash(hash: string): string | null {
  const m = hash.match(/^#\/(memo|todo)\/([0-9]{1,18})(?:\?|$)/);
  return m ? `@${m[1]}:${m[2]}` : null;
}

/** マス目の候補。今開いているものを省いて新しい順に（消えたものを除いた後でも埋まるよう、多めに渡す） */
export function recentPlaces(trail: string[], current: string | null, n = PLACE_COUNT * 2): string[] {
  return trail.filter((k) => k.startsWith("@") && k !== current).slice(0, n);
}

/** 飛び先。「@」で始まるのはタスク・メモ、ほかはセッション */
export function targetOf(key: string): string {
  if (!key.startsWith("@")) return hrefOf(key);
  const [kind, id] = key.slice(1).split(":");
  return `#/${kind}/${id}`;
}

interface Place {
  key: string;
  kind: "memo" | "todo";
  title: string;
  /** 小さく添える言葉（プロジェクト） */
  sub: string;
  done: boolean;
}

/** 端末の写し（IndexedDB）から題を引く。端末に無い・消えた・アーカイブしたものは出さない */
async function loadPlaces(keys: string[]): Promise<Place[]> {
  const got = await Promise.all(
    keys.map(async (key): Promise<Place | null> => {
      const [kind, raw] = key.slice(1).split(":");
      const id = Number(raw);
      try {
        if (kind === "memo") {
          const m = await memoSync.get(id);
          if (!m || m.archivedAt) return null;
          return { key, kind, title: m.title || t("無題のメモ"), sub: m.project ?? "", done: false };
        }
        const x = await taskSync.get(id);
        if (!x) return null;
        return { key, kind: "todo", title: x.title || t("無題のタスク"), sub: x.project ?? "", done: x.status === "done" };
      } catch {
        return null;
      }
    }),
  );
  return got.filter((p): p is Place => p !== null).slice(0, PLACE_COUNT);
}

/** 状態の点と言葉（セッション一覧と同じ: 承認待ち＝オレンジの点滅、作業中＝緑） */
function status(s: SessionInfo): { text: string; dot: string } {
  if (s.waiting) return { text: t("承認待ち"), dot: "gh-blink bg-orange" };
  if (s.working) return { text: t("作業中"), dot: "bg-lime" };
  return { text: ago(s.last), dot: "" };
}

export function SessionSwitcher({ snap, hash }: { snap: Snapshot | null; hash: string }) {
  const agents = useAgents();
  const ids = agents.filter((a) => a.available).map((a) => a.id);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const current = sessionOfHash(hash);
  const currentRef = useRef(current);
  currentRef.current = current;

  const place = placeOfHash(hash);
  const placeRef = useRef(place);
  placeRef.current = place;

  // 開いたセッションを順に覚える
  useEffect(() => {
    if (current) remember(TRAIL, JSON.stringify(pushTrail(readTrail(), current)));
  }, [current]);
  // 開いたタスク・メモも順に覚える
  useEffect(() => {
    if (place) remember(PLACE_TRAIL, JSON.stringify(pushTrail(readTrail(PLACE_TRAIL), place)));
  }, [place]);
  const [places, setPlaces] = useState<Place[]>([]);

  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SessionInfo[] | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const press = useRef<{ x: number; y: number; id: number; timer: ReturnType<typeof setTimeout> | null; held: boolean; moved: boolean; slid: boolean } | null>(null);
  const hotRef = useRef<string | null>(null);

  const [lines, setLines] = useState<Record<string, string>>({});
  /** 並べた数件だけ、最新の返事の1行目を読む（覚えている分は先に出す） */
  const loadLines = (list: SessionInfo[]) => {
    const known: Record<string, string> = {};
    for (const s of list) {
      const c = cachedLastLine(s);
      if (c !== null) known[sessionKey(s)] = c;
    }
    setLines(known);
    for (const s of list)
      void loadLastLine(s)
        .then((text) => setLines((m) => (m[sessionKey(s)] === text ? m : { ...m, [sessionKey(s)]: text })))
        .catch(() => {});
  };
  const load = () => {
    void loadPlaces(recentPlaces(readTrail(PLACE_TRAIL), placeRef.current))
      .then(setPlaces)
      .catch(() => setPlaces([]));
    const now = idsRef.current;
    const cached = cachedSessions(now);
    const first = cached.length ? recentSessions(cached, currentRef.current) : null;
    setItems(first);
    if (first) loadLines(first);
    void loadAllSessionsOnce(now).then((all) => {
      const list = recentSessions(all, currentRef.current);
      setItems(list);
      loadLines(list);
    });
  };
  const close = () => {
    setOpen(false);
    setHot(null);
    hotRef.current = null;
    setAdding(null);
  };
  /** 新しいタスクの題を打っている間の文字（null なら打っていない） */
  const [adding, setAdding] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const addTask = async () => {
    const title = (adding ?? "").trim();
    if (!title || saving) return;
    setSaving(true);
    try {
      const x = await createTask({ title });
      close();
      location.hash = `#/todo/${x.id}`;
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  };
  /** 開いたまま、光らせていた行だけ消す */
  const unhot = () => {
    setHot(null);
    hotRef.current = null;
    liftedAt.current = Date.now();
  };
  /**
   * 長押しの指を離した時刻。タッチでは、押してから 0.5 秒ほどで離すと端末が「タップ」とみなし、
   * 離した位置（今は覆いの上）へ click を送ってくる。それで閉じないよう、離した直後の click は無視する
   */
  const liftedAt = useRef(0);
  const veilClick = () => {
    if (Date.now() - liftedAt.current < LIFT_GUARD_MS) return;
    close();
  };
  const jump = (key: string) => {
    close();
    if (key !== currentRef.current) location.hash = targetOf(key);
  };
  const back = () => {
    const prev = previousOf(readTrail(), currentRef.current);
    haptic("tap");
    if (prev) location.hash = hrefOf(prev);
    // まだ1つも開いていなければ、セッションの画面（最後のエージェント）へ
    else if (!location.hash.startsWith("#/session")) location.hash = "#/session";
  };
  const pick = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-switch]");
    const key = el?.dataset.switch ?? null;
    if (key !== hotRef.current) {
      hotRef.current = key;
      setHot(key);
      if (key) haptic("tap");
    }
  };

  // Escape で閉じる（PC）
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [open]);

  return (
    <>
      <button
        type="button"
        aria-label={t("セッションを切り替える（押す: 1つ前へ・長押し: 直近の一覧）")}
        data-noswipe="1" className="pl-switch gh-nocallout fixed right-[3px] top-1/2 z-40 flex h-14 w-6 -translate-y-1/2 touch-none select-none items-center justify-center"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          // 指が3点の外へ出ても、離すまでここで受け取る
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            /* 取れない環境では、3点の上での動きだけを見る */
          }
          const p = { x: e.clientX, y: e.clientY, id: e.pointerId, timer: null as ReturnType<typeof setTimeout> | null, held: false, moved: false, slid: false };
          p.timer = setTimeout(() => {
            p.held = true;
            haptic("tap");
            load();
            setOpen(true);
          }, HOLD_MS);
          press.current = p;
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (!p || p.id !== e.pointerId) return;
          if (p.held) {
            // 一覧が出てから指をなぞった（＝なぞって選ぶつもり）
            if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP_PX * 2) p.slid = true;
            return pick(e.clientX, e.clientY);
          }
          if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP_PX) {
            // 長押しが決まる前に動いた: 押したことにしない
            p.moved = true;
            if (p.timer) clearTimeout(p.timer);
          }
        }}
        onPointerUp={(e) => {
          const p = press.current;
          press.current = null;
          if (!p || p.id !== e.pointerId) return;
          if (p.timer) clearTimeout(p.timer);
          if (p.held) {
            pick(e.clientX, e.clientY);
            const key = hotRef.current;
            if (key) jump(key);
            // なぞって行の外で離した: やめる
            else if (p.slid) close();
            // 長押しして、その場で指を離した: 一覧を開いたままにして、押して選べるようにする（外を押すと閉じる）
            else unhot();
          } else if (!p.moved) back();
        }}
        onPointerCancel={() => {
          const p = press.current;
          press.current = null;
          if (p?.timer) clearTimeout(p.timer);
          // 一覧が出た後に端末が長押しの動き（選択など）で指を取り上げたときも、閉じずに押して選べるようにする
          if (p?.held) unhot();
          else close();
        }}
      >
        <span aria-hidden className="flex flex-col gap-[3px] rounded-pill bg-paper/60 px-[5px] py-[6px] opacity-70">
          <i className="block size-[3px] rounded-full bg-mute" />
          <i className="block size-[3px] rounded-full bg-mute" />
          <i className="block size-[3px] rounded-full bg-mute" />
        </span>
      </button>
      {open && (
        // 下にタスク・メモのマス目が付くので、全体を少し上に寄せる（下の余白を多めに）。低い画面ではスクロールできる
        // 長押しのまま出るので、端末の長押しの動き（文字の選択・メニュー）を起こさない
        <div className="pl-switch-veil gh-nocallout fixed inset-0 z-[45] flex select-none justify-center overflow-y-auto bg-black/55 px-5 pb-[10vh] pt-4" onClick={veilClick} onContextMenu={(e) => e.preventDefault()} role="dialog" aria-label={t("直近のセッション")}>
          <div className="my-auto w-full max-w-[400px]">
            <div className="mb-2.5 px-1 text-center text-[11.5px] font-medium text-white/80">{t("なぞって離すか、押して切り替え")}</div>
            {items === null ? (
              <div className="pl-switch-card rounded-2xl px-4 py-6 text-center text-[13px] text-mute">{t("読み込み中…")}</div>
            ) : items.length === 0 ? (
              <div className="pl-switch-card rounded-2xl px-4 py-6 text-center text-[13px] text-mute">{t("ほかのセッションがない")}</div>
            ) : (
              <ul className="flex flex-col gap-3">
                {items.map((s, i) => {
                  const key = sessionKey(s);
                  const who = profileOf(snap?.agents ?? [], s.agent);
                  const st = status(s);
                  const line = lines[key];
                  const on = hot === key;
                  return (
                    <li key={key} className="pl-switch-in" style={{ animationDelay: `${i * 28}ms` }}>
                      <button
                        type="button"
                        data-switch={key}
                        data-hot={on || undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          jump(key);
                        }}
                        className="pl-switch-card flex min-h-[72px] w-full items-center gap-3.5 rounded-2xl px-4 py-2.5 text-left"
                        style={on ? { boxShadow: `0 0 0 2px ${who.color}, 0 14px 34px -10px rgb(0 0 0 / 0.55)` } : undefined}
                      >
                        <Avatar p={who} size={46} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline gap-2">
                            <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{s.title || t("新しいセッション")}</span>
                            <span className="flex flex-none items-center gap-1.5 text-[11px] text-mute">
                              {st.dot && <span className={`size-1.5 rounded-full ${st.dot}`} />}
                              {st.text}
                            </span>
                          </span>
                          <span className={`mt-1 block truncate text-[12.5px] leading-snug ${line ? "text-ink-2" : "text-mute"}`}>
                            {line === undefined ? "…" : line || t("まだ返事がない")}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {/* タスク・メモ: 見出しの横に「新しく作る」、下に最近開いたものを1行の小さな札で */}
            <div className="mb-1.5 mt-4 flex items-center gap-1.5 px-1">
              <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-white/80">{t("タスク・メモ")}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setAdding((x) => (x === null ? "" : null));
                }}
                aria-expanded={adding !== null}
                className="pl-switch-card flex h-7 flex-none items-center gap-1 rounded-pill px-2.5 text-[11.5px] font-semibold text-ink"
              >
                {t("＋タスク")}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  close();
                  location.hash = "#/memo/new";
                }}
                className="pl-switch-card flex h-7 flex-none items-center gap-1 rounded-pill px-2.5 text-[11.5px] font-semibold text-ink"
              >
                {t("＋メモ")}
              </button>
            </div>
            {adding !== null && (
              <form
                className="pl-switch-card mb-1.5 flex h-9 items-center gap-1.5 rounded-lg pl-2.5 pr-1"
                onClick={(e) => e.stopPropagation()}
                onSubmit={(e) => {
                  e.preventDefault();
                  void addTask();
                }}
              >
                <input
                  autoFocus
                  value={adding}
                  onChange={(e) => setAdding(e.target.value)}
                  placeholder={t("新しいタスクの題")}
                  aria-label={t("新しいタスクの題")}
                  enterKeyHint="done"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-mute"
                />
                <button type="submit" disabled={!adding.trim() || saving} className="h-7 flex-none rounded-md bg-ink px-2.5 text-[11.5px] font-semibold text-paper disabled:opacity-40">
                  {t("作る")}
                </button>
              </form>
            )}
            {places.length > 0 && (
              <ul className="grid grid-cols-2 gap-1.5">
                {places.map((p, i) => (
                  <li key={p.key} className="pl-switch-in min-w-0" style={{ animationDelay: `${(SWITCH_COUNT + i) * 28}ms` }}>
                    <button
                      type="button"
                      data-switch={p.key}
                      data-hot={hot === p.key || undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        jump(p.key);
                      }}
                      title={p.sub ? `${p.title}（${p.sub}）` : p.title}
                      className={`pl-switch-card flex h-9 w-full min-w-0 items-center gap-1.5 rounded-lg px-2.5 text-left ${p.done ? "text-mute" : "text-ink-2"}`}
                    >
                      <span className="flex-none" aria-hidden>
                        <Icon name={p.kind === "memo" ? "memo" : p.done ? "taskDone" : "todo"} size={14} />
                      </span>
                      <span className={`min-w-0 flex-1 truncate text-[12px] font-semibold ${p.done ? "line-through" : "text-ink"}`}>{p.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  );
}
