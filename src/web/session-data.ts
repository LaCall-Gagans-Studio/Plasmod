// セッションのデータ: 一覧・会話・未読・クレジット・覚えておく値
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ChatMessage, ClaudeLimits, HermesMessage, HistoryCursor, ModelEntry, NousCredits, OlderPage, RuntimeKind, SessionInfo, SessionView, Snapshot } from "../shared/types";
import { CLAUDE_AGENT } from "../shared/types";
import { isTalkText } from "../shared/messages";
import { checkReply } from "./perf";
import { profileOf } from "./ui";

interface AgentEntry {
  id: string;
  available: boolean;
  runtime?: RuntimeKind;
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const body = (await r.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!r.ok || body.ok === false) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body;
}

export function useAgents() {
  return useAgentList().agents;
}

/** 起動直後やデプロイ中はサーバーがまだ答えないことがある。待つ間隔（ms）。尽きたら error */
const AGENT_RETRY_MS = [1500, 3000, 5000, 8000, 12000];

/**
 * エージェントの一覧と、読み込みの状態。失敗したら少しずつ間をあけて読み直す（「つながっていない」をすぐ出さない）。
 * since は待ち始めた時刻（長く待っているときに言葉を変える）
 */
export function useAgentList(): { agents: AgentEntry[]; state: "loading" | "ok" | "error"; since: number; error: string | null; retry: () => void } {
  const [agents, setAgents] = useState<AgentEntry[]>([]);
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [since, setSince] = useState(() => Date.now());
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (n: number) =>
      getJson<{ agents: AgentEntry[] }>("/api/sessions")
        .then((b) => {
          if (!alive) return;
          setAgents(b.agents);
          setState("ok");
        })
        .catch((e) => {
          if (!alive) return;
          if (n < AGENT_RETRY_MS.length) timer = setTimeout(() => void attempt(n + 1), AGENT_RETRY_MS[n]);
          else {
            setError(e instanceof Error ? e.message : String(e));
            setState("error");
          }
        });
    void attempt(0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [round]);
  const retry = useCallback(() => {
    setState("loading");
    setError(null);
    setSince(Date.now());
    setRound((x) => x + 1);
  }, []);
  return { agents, state, since, error, retry };
}

/** セッションの一覧から cron の回を省くか（既定はオン）。端末に覚え、開いている一覧すべてに効かせる */
const HIDE_CRON = "gh-hide-cron";

const hideCronListeners = new Set<() => void>();

export function useHideCron(): [boolean, (v: boolean) => void] {
  const hide = useSyncExternalStore(
    (fn) => (hideCronListeners.add(fn), () => void hideCronListeners.delete(fn)),
    () => recall(HIDE_CRON) !== "0",
  );
  const set = (v: boolean) => {
    remember(HIDE_CRON, v ? null : "0");
    for (const fn of hideCronListeners) fn();
  };
  return [hide, set];
}

const visible = (list: SessionInfo[], hideCron: boolean) => (hideCron ? list.filter((s) => !s.cron) : list);

// 開いたことのある一覧・会話は覚えておき、戻ったときはすぐ出して裏で新しくする
const sessionsCache = new Map<string, SessionInfo[]>();
const viewCache = new Map<string, SessionView>();

/** 同じエージェントの一覧を取り直さずに使い回す時間（ms）。未読の判定・一覧・全員の一覧が、同じ画面で別々に取りに行くのを1回にする */
export const LIST_SHARE_MS = 2_000;
const listRunning = new Map<string, Promise<SessionInfo[]>>();
const listAt = new Map<string, number>();

/**
 * エージェントのセッション一覧（cron も含む生の一覧）を取る。画面のあちこち（未読・一覧・全員の一覧）から呼ばれても、
 * 実行中のものがあれば同じ結果を待ち、取ってから LIST_SHARE_MS 以内なら覚えている一覧を返す。
 * fresh=true は「いまの状態が要る」とき（覚えは使わず、実行中のものがあればそれを待つ）
 */
export function fetchSessionList(agent: string, opts: { fresh?: boolean; now?: () => number } = {}): Promise<SessionInfo[]> {
  const now = opts.now ?? Date.now;
  const hit = sessionsCache.get(agent);
  if (!opts.fresh && hit && now() - (listAt.get(agent) ?? 0) < LIST_SHARE_MS) return Promise.resolve(hit);
  const going = listRunning.get(agent);
  if (going) return going;
  const p = getJson<{ sessions: SessionInfo[] }>(`/api/sessions/${agent}`)
    .then((b) => {
      sessionsCache.set(agent, b.sessions);
      listAt.set(agent, now());
      return b.sessions;
    })
    .finally(() => {
      if (listRunning.get(agent) === p) listRunning.delete(agent);
    });
  listRunning.set(agent, p);
  return p;
}

/** 覚えている一覧を、エージェントをまたいで1本にする（まだ読んでいないエージェントの分は無い） */
export function cachedSessions(agents: string[]): SessionInfo[] {
  return agents.flatMap((id) => sessionsCache.get(id) ?? []);
}

/** エージェントすべての一覧を1回だけ読み直す（読めなかった分は覚えている一覧を使う）。cron の回は省く */
export async function loadAllSessionsOnce(agents: string[]): Promise<SessionInfo[]> {
  const got = await Promise.all(
    agents.map((id) =>
      fetchSessionList(id).catch(() => sessionsCache.get(id) ?? []),
    ),
  );
  return got.flat().filter((s) => !s.cron);
}

/** 最新の返事の1行目。セッションの最後の動き（last）が同じあいだは読み直さない */
const lastLineCache = new Map<string, { last: number; text: string }>();

export function cachedLastLine(s: SessionInfo): string | null {
  const hit = lastLineCache.get(`${s.agent}:${s.id}`);
  return hit && hit.last === s.last ? hit.text : hit?.text ?? null;
}

export async function loadLastLine(s: SessionInfo): Promise<string> {
  const key = `${s.agent}:${s.id}`;
  const hit = lastLineCache.get(key);
  if (hit && hit.last === s.last) return hit.text;
  const b = await getJson<{ text: string }>(`/api/sessions/${s.agent}/${encodeURIComponent(s.id)}/last`);
  lastLineCache.set(key, { last: s.last, text: b.text });
  return b.text;
}

export function useSessions(agent: string | null, refreshKey = 0) {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(() => (agent ? sessionsCache.get(agent) ?? null : null));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!agent) return;
    let alive = true;
    // refreshKey が進んだとき（ピン留め・削除などの直後）は、使い回しの一覧ではなく取り直す
    let fresh = refreshKey > 0;
    const load = () => {
      const again = fresh;
      fresh = false;
      return fetchSessionList(agent, { fresh: again })
        .then((list) => {
          if (!alive) return;
          setSessions(list);
          setError(null);
        })
        .catch((e) => alive && setError(String(e.message ?? e)));
    };
    setSessions(sessionsCache.get(agent) ?? null);
    void load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [agent, refreshKey]);
  const [hideCron] = useHideCron();
  return { sessions: sessions && visible(sessions, hideCron), error };
}

/** 「全員」: 話せるエージェントすべてのセッションを、新しい順（ピン留めが先）に1本の一覧にする */
export function useAllSessions(agents: AgentEntry[], refreshKey = 0) {
  const ids = agents.filter((a) => a.available).map((a) => a.id).join(",");
  const [raw, setRaw] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!ids) return void setRaw(null);
    const list = ids.split(",");
    let alive = true;
    const cached = list.map((id) => sessionsCache.get(id));
    setRaw(cached.every((c) => c) ? cached.flatMap((c) => c ?? []) : null);
    let fresh = refreshKey > 0;
    const load = async () => {
      const again = fresh;
      fresh = false;
      const got = await Promise.all(
        list.map((id) => fetchSessionList(id, { fresh: again }).catch(() => sessionsCache.get(id) ?? null)),
      );
      if (!alive) return;
      // 1つも読めなければエラー。一部だけ読めなかったときは、読めた分を出す
      if (got.every((g) => g === null)) return void setError("セッションの一覧を読めなかった");
      setRaw(got.flatMap((g) => g ?? []));
      setError(null);
    };
    void load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ids, refreshKey]);
  const [hideCron] = useHideCron();
  const sessions = useMemo(
    () => (raw ? visible(raw, hideCron).sort((a, b) => (b.pinnedAt ? 1 : 0) - (a.pinnedAt ? 1 : 0) || b.last - a.last) : null),
    [raw, hideCron],
  );
  return { sessions, error };
}

export function useView(agent: string | null, id: string | null, ms = 2000) {
  const cacheKey = `${agent}:${id}`;
  const [view, setView] = useState<SessionView | null>(() => viewCache.get(cacheKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setView(viewCache.get(cacheKey) ?? null);
    if (!agent || !id) return;
    let alive = true;
    const load = () =>
      getJson<{ view: SessionView }>(`/api/sessions/${agent}/${encodeURIComponent(id)}`)
        .then((b) => {
          if (!alive) return;
          viewCache.set(cacheKey, b.view);
          setView(b.view);
          setError(null);
          checkReply(agent, id, b.view);
        })
        .catch((e) => alive && setError(String(e.message ?? e)));
    void load();
    const t = setInterval(load, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [agent, id, ms, cacheKey]);
  return { view, error };
}

/** Nous のクレジット。Hermes の「You've used $X of your $Y cap」と同じもの */
export function useCredits(enabled: boolean, agent: string) {
  const [credits, setCredits] = useState<NousCredits | null>(null);
  const stopped = credits?.paidAccess === false;
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setCredits(null);
    // 取れなかったときは前の値を黙って使い続けず、取れなかったと分かるようにする（止まっている表示が回復後も残らないように）
    const load = () =>
      getJson<NousCredits | null>(`/api/system/credits?agent=${encodeURIComponent(agent)}`)
        .then((c) => alive && setCredits(c))
        .catch(() => alive && setCredits((p) => (p ? { ...p, error: p.error ?? "最新の残高を取得できなかった" } : p)));
    void load();
    // 止まっていると出ているあいだは1分ごと、そうでなければ5分ごと。画面に戻ったときも取り直す
    const t = setInterval(load, stopped ? 60_000 : 300_000);
    const vis = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", vis);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [enabled, stopped, agent]);
  return enabled ? credits : null;
}

export const usd = (n: number) => `$${n.toFixed(2)}`;

/** Claude のサブスクの枠（5時間・週・追加利用の月の上限）。サブスクで動くエージェントのときだけ値が入る */
export function useClaudeLimits(agent: string) {
  const [limits, setLimits] = useState<ClaudeLimits | { error: string } | null>(null);
  useEffect(() => {
    let alive = true;
    setLimits(null);
    const load = () =>
      getJson<ClaudeLimits | { error: string } | null>(`/api/system/claude-limits?agent=${encodeURIComponent(agent)}`)
        .then((l) => alive && setLimits(l))
        // 取れなかったときは前の値を残す（枠は急に変わらない）。初回なら何も出さない
        .catch(() => undefined);
    void load();
    // 枠の元は bridge の5分キャッシュ。5分ごとと、画面に戻ったときに取り直す
    const t = setInterval(load, 300_000);
    const vis = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", vis);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [agent]);
  return limits;
}

/** 新しいセッションで使うモデルと考える深さ（effort）。effort は既定（未設定）なら null */
export interface AgentModel {
  model: string;
  provider: string | null;
  effort: string | null;
}

/** /api/system/models の一覧から、そのエージェントの「次のセッション」のモデルを引く。Claude Code は会話の方 */
export function agentModel(entries: ModelEntry[], agent: string): AgentModel | null {
  const e = entries.find((m) => m.key === (agent === CLAUDE_AGENT ? "dev:chat" : `hermes:${agent}`));
  if (!e || e.error || !e.current || e.current === "?") return null;
  const parts = e.current.split(" · ");
  const model = parts.length > 1 ? parts.slice(1).join(" · ") : e.current;
  return { model, provider: parts.length > 1 ? parts[0] : null, effort: e.effort?.current || null };
}

let modelCache: { at: number; p: Promise<ModelEntry[]> } | null = null;
/** 一覧は仲介を呼ぶので、1分は同じものを使い回す（切り替えたあとは1分以内に追いつく） */
function loadModels(): Promise<ModelEntry[]> {
  if (modelCache && Date.now() - modelCache.at < 60_000) return modelCache.p;
  const p = getJson<ModelEntry[]>("/api/system/models").catch((e) => {
    modelCache = null;
    throw e;
  });
  modelCache = { at: Date.now(), p };
  return p;
}

/** 新しいセッションの相手が使うモデル。取れなければ null（何も出さない） */
export function useAgentModel(agent: string | null): AgentModel | null {
  const [m, setM] = useState<AgentModel | null>(null);
  useEffect(() => {
    setM(null);
    if (!agent) return;
    let alive = true;
    loadModels()
      .then((l) => alive && setM(Array.isArray(l) ? agentModel(l, agent) : null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [agent]);
  return m;
}

export interface LimitItem {
  key: string;
  /** 短い名前（5時間・週・週 Opus・月の追加） */
  label: string;
  percent: number;
  resets_at: number | null;
  warn: boolean;
}

const SHORT: Record<string, string> = { five_hour: "5時間", seven_day: "週", seven_day_opus: "週 Opus", seven_day_sonnet: "週 Sonnet", seven_day_oauth_apps: "週 外部アプリ" };

/** セッションの上に並べる枠。5時間と週（全モデル）は必ず、モデル別の週は使っているときだけ、月の追加利用は有効なときだけ */
export function claudeLimitItems(l: ClaudeLimits): LimitItem[] {
  const out: LimitItem[] = [];
  for (const w of l.windows) {
    if (!(w.key in SHORT)) continue;
    if (w.key !== "five_hour" && w.key !== "seven_day" && w.percent <= 0) continue;
    out.push({ key: w.key, label: SHORT[w.key], percent: w.percent, resets_at: w.resets_at, warn: w.percent >= 75 });
  }
  const ex = l.extra;
  const p = ex ? (ex.percent ?? (ex.used !== null && ex.limit ? (ex.used / ex.limit) * 100 : null)) : null;
  if (p !== null) out.push({ key: "extra", label: "月の追加", percent: p, resets_at: null, warn: p >= 75 });
  return out;
}

/** 使った額と月の枠（無ければ null） */
// 月の枠に対して使った額は、使用量の画面と同じ計算を使う（枠を超えて残っているときの over も）
export { creditsUsed } from "../shared/accounts";

/** 上にスクロールして読み込んだ前の会話 */
export interface OlderState {
  items: (ChatMessage | HermesMessage)[];
  cursor: HistoryCursor | null;
  loading: boolean;
  error: string | null;
  load: () => void;
}

/** 前の会話を、上の端に来たら読み込む。セッションを切り替えたら空に戻す */
export function useOlder(agent: string, id: string | null, view: SessionView | null): OlderState {
  const [items, setItems] = useState<(ChatMessage | HermesMessage)[]>([]);
  const [cursor, setCursor] = useState<HistoryCursor | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    setItems([]);
    setCursor(null);
    setError(null);
  }, [agent, id]);
  // 最初の目印は、最新の画面（view）から
  const start = cursor ?? view?.cursor ?? null;
  const load = useCallback(() => {
    if (!id || !start?.more || busy.current) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    const q = new URLSearchParams({ before: start.before, ...(start.offset !== undefined ? { offset: String(start.offset) } : {}) });
    getJson<OlderPage>(`/api/sessions/${agent}/${encodeURIComponent(id)}/older?${q}`)
      .then((p) => {
        setItems((x) => [...p.messages, ...x]);
        setCursor(p.cursor);
      })
      .catch((e) => setError(String(e.message ?? e)))
      .finally(() => {
        busy.current = false;
        setLoading(false);
      });
  }, [agent, id, start?.before, start?.offset, start?.more]);
  return { items, cursor: start, loading, error, load };
}

export const NAME = (snap: Snapshot | null, id: string) => (snap ? profileOf(snap.agents, id).name : id);

/** 最後に開いていたエージェントとセッション（トップに戻ったときに同じものを出す）。保存できない環境では覚えないだけ */
export const LAST_AGENT = "gh-last-agent";

export const lastSessionKey = (agent: string) => `gh-last-session:${agent}`;

export function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function remember(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* 覚えられないだけ */
  }
}

/** ホームの中央に置く小さい版 */
const CHAT_SEEN = "gh-chat-seen";

/** エージェントごとに、チャットを最後に見た時刻（ms）。端末にも覚える（サーバーと共有。useChatUnread） */
function seenMap(): Record<string, number> {
  try {
    const v = JSON.parse(recall(CHAT_SEEN) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** セッションごとに、最後に見た時刻（ms）。キーは sessionKey（<agent>:<id>）。端末にも覚える（サーバーと共有） */
const SESSION_SEEN = "gh-session-seen";

function sessionSeenMap(): Record<string, number> {
  try {
    const v = JSON.parse(recall(SESSION_SEEN) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** 既読の覚え（エージェントごとの基準の時刻と、セッションごと） */
export type SeenState = { agents: Record<string, number>; sessions: Record<string, number> };

/** 2つの既読を、キーごとに大きいほうの時刻でまとめる（端末の覚えとサーバーの覚え） */
export function mergeSeen(a: SeenState, b: SeenState): SeenState {
  const max = (x: Record<string, number>, y: Record<string, number>) => {
    const out = { ...x };
    for (const [k, v] of Object.entries(y)) if (!(out[k] >= v)) out[k] = v;
    return out;
  };
  return { agents: max(a.agents, b.agents), sessions: max(a.sessions, b.sessions) };
}

/** a のうち b より新しい（または b に無い）キーだけ。サーバーへ送る差分 */
export function seenDelta(a: SeenState, b: SeenState): SeenState {
  const pick = (x: Record<string, number>, y: Record<string, number>) => Object.fromEntries(Object.entries(x).filter(([k, v]) => !(y[k] >= v)));
  return { agents: pick(a.agents, b.agents), sessions: pick(a.sessions, b.sessions) };
}

/**
 * 未読を決める（純関数）。セッションは、動いた時刻がエージェントの基準の時刻とそのセッションを最後に見た時刻の
 * どちらよりも新しければ未読。エージェントは、未読のセッションが1つでもあれば未読。
 * - 初めて見るエージェント: 今の状態を既読にする（基準を一番新しい時刻に）
 * - 開いているセッション（active）: 見ているので既読にする
 * - 未読のセッションが無くなったエージェント: 基準を一番新しい時刻に進め、セッションごとの覚えを捨てる（覚えが増え続けない）
 * 返す seen は、覚え直した後の状態
 */
export function computeUnread(lists: readonly (readonly [string, readonly SessionInfo[]])[], seen: SeenState, active: { agent: string; session: string | null } | null): { agents: Set<string>; sessions: Set<string>; seen: SeenState } {
  const agents = { ...seen.agents };
  const sessions = { ...seen.sessions };
  const unreadAgents = new Set<string>();
  const unreadSessions = new Set<string>();
  for (const [id, list] of lists) {
    const last = Math.max(0, ...list.map((s) => s.last));
    if (!last) continue;
    if (agents[id] === undefined) {
      agents[id] = last;
      continue;
    }
    const base = agents[id];
    let any = false;
    for (const s of list) {
      const key = sessionKey({ agent: id, id: s.id });
      if (active && active.agent === id && active.session === s.id) {
        if (s.last > (sessions[key] ?? 0)) sessions[key] = s.last;
        continue;
      }
      if (s.last > Math.max(base, sessions[key] ?? 0)) {
        any = true;
        unreadSessions.add(key);
      }
    }
    if (any) unreadAgents.add(id);
    else {
      agents[id] = Math.max(base, last);
      for (const k of Object.keys(sessions)) if (k.startsWith(`${id}:`)) delete sessions[k];
    }
  }
  return { agents: unreadAgents, sessions: unreadSessions, seen: { agents, sessions } };
}

/** 未読。has はエージェントの id、session はセッション（agent と id）で引く。size は未読のエージェントの数 */
export type ChatUnread = { has: (agent: string) => boolean; size: number; session: (s: { agent: string; id: string }) => boolean };

/** セッションを最後に見た時刻を進める（純関数）。小さい値では戻さない */
export function markSessionSeen(seen: SeenState, key: string, last: number): SeenState {
  if (!(last > (seen.sessions[key] ?? 0))) return seen;
  return { agents: seen.agents, sessions: { ...seen.sessions, [key]: last } };
}

/** 直前に離れたセッションを既読にする取り直しが終わるのを待つための印（次の未読の計算はこれを待つ） */
let leavingSeen: Promise<void> | null = null;

/** 既読が進んだ（開いた・離れた・メニューで既読にした）ときに、未読の表示を数え直してもらうための窓口 */
const seenListeners = new Set<() => void>();

/** 既読が進んだときに呼ばれる。返す関数で外す */
export function subscribeSeen(fn: () => void): () => void {
  seenListeners.add(fn);
  return () => void seenListeners.delete(fn);
}

/**
 * セッションを既読にする。端末の覚えをすぐ進め（ネットワークを待たない）、開いている全部の未読の表示を同じ瞬間に数え直し、
 * サーバーへも送る（別の端末に伝わる）。last を省くと、覚えている一覧にある最新の動き。小さい値では戻さない。
 * 返す Promise はサーバーへ送り終わるまで（失敗しても解決する）
 */
export function markSessionRead(agent: string, session: string, last?: number): Promise<void> {
  const at = last ?? sessionsCache.get(agent)?.find((x) => x.id === session)?.last;
  let sent: Promise<void> = Promise.resolve();
  if (at) {
    const key = sessionKey({ agent, id: session });
    const local: SeenState = { agents: seenMap(), sessions: sessionSeenMap() };
    const next = markSessionSeen(local, key, at);
    if (next !== local) {
      remember(SESSION_SEEN, JSON.stringify(next.sessions));
      sent = fetch("/api/chat-seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agents: {}, sessions: { [key]: at } }) })
        .then(() => undefined)
        .catch(() => undefined);
    }
  }
  for (const fn of seenListeners) fn();
  return sent;
}

/**
 * 開いていたセッションを離れるとき（別のセッションへ・画面を閉じる）、そのとき一番新しい状態まで既読にする。
 * 離れた瞬間の表示は markSessionRead（覚えている最新）で即座に既読にし、これは読んでいる最中に届いた返事の分を取り直して追いつく
 */
function markLeft(agent: string, session: string): Promise<void> {
  return fetchSessionList(agent, { fresh: true })
    .then((list) => {
      const s = list.find((x) => x.id === session);
      return s ? markSessionRead(agent, session, s.last) : undefined;
    })
    .catch(() => {});
}

/**
 * 未読のエージェントとセッション。開いているセッション（active）は見ているので、読むたびに既読にする。
 * エージェントを開いただけでは既読にしない（どのセッションが未読か分かるように、セッションを開くまで残す）
 */
export function useChatUnread(agents: AgentEntry[], active: { agent: string; session: string | null } | null): ChatUnread {
  const [state, setState] = useState<{ agents: Set<string>; sessions: Set<string> }>({ agents: new Set(), sessions: new Set() });
  const [hideCron] = useHideCron();
  const ids = agents.filter((a) => a.available).map((a) => a.id).join(",");
  const activeAgent = active?.agent ?? null;
  const activeSession = active?.session ?? null;
  // 最後に取れた一覧（開いた・離れたときに、取り直しを待たずに数え直すために覚える）と、いま開いているセッション
  const listsRef = useRef<(readonly [string, readonly SessionInfo[]])[]>([]);
  const activeRef = useRef<{ agent: string; session: string | null } | null>(null);
  // 開いた・離れた瞬間に既読にする。描画の前（layout）に済ませ、離れた直後の一瞬も黄色の丸を残さない
  useLayoutEffect(() => {
    activeRef.current = activeAgent ? { agent: activeAgent, session: activeSession } : null;
    if (activeAgent && activeSession) void markSessionRead(activeAgent, activeSession);
    else for (const fn of seenListeners) fn();
    return () => {
      if (!activeAgent || !activeSession) return;
      void markSessionRead(activeAgent, activeSession);
      // 読んでいる最中に届いた返事の分まで追いつく。次の未読の数え直しはこれを待つ
      const p = markLeft(activeAgent, activeSession).finally(() => {
        if (leavingSeen === p) leavingSeen = null;
      });
      leavingSeen = p;
    };
  }, [activeAgent, activeSession]);
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    // 取り直さずに、覚えている一覧と端末の既読から数え直す（既読にした直後の表示用）
    const recompute = () => {
      if (!alive || !listsRef.current.length) return;
      const local: SeenState = { agents: seenMap(), sessions: sessionSeenMap() };
      const r = computeUnread(listsRef.current, local, activeRef.current);
      remember(CHAT_SEEN, JSON.stringify(r.seen.agents));
      remember(SESSION_SEEN, JSON.stringify(r.seen.sessions));
      setState({ agents: r.agents, sessions: r.sessions });
    };
    const unsubscribe = subscribeSeen(recompute);
    const load = async () => {
      // 直前に離れたセッションの既読が付くのを待ってから数える（先に数えると、離れた直後だけ未読の丸が出る）
      if (leavingSeen) await leavingSeen;
      // 一覧（エージェントごと）と、サーバーの既読は待ち合わせずに同時に取る。
      // 一覧は画面の他の取得（セッション一覧・全員の一覧）と同じ口を使い、同じ一覧を何度も取りに行かない
      const [lists, remote] = await Promise.all([
        Promise.all(
          ids.split(",").map((id) =>
            fetchSessionList(id)
              .then((l) => [id, visible(l, hideCron)] as const)
              .catch(() => [id, [] as SessionInfo[]] as const),
          ),
        ),
        // 既読は端末をまたいで共有する。サーバーの覚えと端末の覚えを大きいほうでまとめ、増えた分だけ送り返す。取れなければ端末の覚えだけで動く
        getJson<{ agents?: Record<string, number>; sessions?: Record<string, number> }>("/api/chat-seen")
          .then((b): SeenState => ({ agents: b.agents ?? {}, sessions: b.sessions ?? {} }))
          .catch(() => null),
      ]);
      if (!alive) return;
      listsRef.current = lists;
      const local: SeenState = { agents: seenMap(), sessions: sessionSeenMap() };
      const r = computeUnread(lists, remote ? mergeSeen(local, remote) : local, activeRef.current);
      remember(CHAT_SEEN, JSON.stringify(r.seen.agents));
      remember(SESSION_SEEN, JSON.stringify(r.seen.sessions));
      if (remote) {
        const d = seenDelta(r.seen, remote);
        if (Object.keys(d.agents).length || Object.keys(d.sessions).length) {
          void fetch("/api/chat-seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(d) }).catch(() => {});
        }
      }
      setState({ agents: r.agents, sessions: r.sessions });
    };
    void load();
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
      unsubscribe();
    };
  }, [ids, hideCron]);
  // 開いたばかりのセッションは、取り直しを待たずに既読に見せる
  const openKey = activeAgent && activeSession ? sessionKey({ agent: activeAgent, id: activeSession }) : null;
  const sessions = openKey && state.sessions.has(openKey) ? new Set([...state.sessions].filter((k) => k !== openKey)) : state.sessions;
  const unreadAgents = new Set([...state.agents].filter((a) => [...sessions].some((k) => k.startsWith(`${a}:`))));
  return { has: (a) => unreadAgents.has(a), size: unreadAgents.size, session: (s) => sessions.has(sessionKey(s)) };
}

export const CHAT_TEAM = "gh-chat-team";

/** チャットの「全員」（どのエージェントでもなく、時系列で全部を並べる）。既定 */
export const ALL = "*";

/** 「全員」か個別のエージェントか、最後に選んだもの（LAST_AGENT は個別のエージェントだけ） */
export const CHAT_PICK = "gh-chat-pick";

/** 「全員」で選ぶセッションは、エージェントが違っても id が被らないよう agent 付きで覚える */
export const sessionKey = (s: { agent: string; id: string }) => `${s.agent}:${s.id}`;


/** 途中経過を畳んだときに出す行数と、最新の塊を積み重ねて出すときの上限（多すぎると重いので、古い分は「…ほか n 件」で畳む） */
export const STEPS_FOLDED = 3;
export const STEPS_LIVE_MAX = 40;

/**
 * 送信中の自分の発言を、最初から「カードから相談を始めました」の札で出すか。
 * サーバーは履歴に載った相談の最初の発言に talk の印を付けて札にする（Hermes の会話だけ）。履歴に載るまでの数秒も同じ見た目にして、
 * 吹き出し→札の切り替わりを無くす。Claude Code の会話は札にしないので、そちらは吹き出しのまま（載った後と揃える）
 */
export function outgoingIsTalk(text: string, view: SessionView | null, agent: string, runtime?: RuntimeKind): boolean {
  if (!isTalkText(text)) return false;
  if (view) return view.kind === "chat";
  return (runtime ?? (agent === CLAUDE_AGENT ? "claude-code" : "hermes")) === "hermes";
}

/**
 * 会話の最後の途中経過の塊（それより後ろに AI の返事・ユーザーの発言が無いもの）の位置。無ければ -1。
 * システム通知は AI・ユーザーの発言ではないので、塊を閉じない
 */
export function liveStepsIndex(msgs: HermesMessage[]): number {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === "steps") return i;
    if (!m.notice || m.noticeFrom === "talk") return -1;
  }
  return -1;
}

/** 途中経過の塊で、隠す（「…ほか n 件」にまとめる）古い行の数。最新の塊は上限まで積み重ね、それ以外は3行に畳む。押して開いたら全部出す */
export function hiddenSteps(count: number, live: boolean, opened: boolean): number {
  if (opened) return 0;
  return Math.max(0, count - (live ? STEPS_LIVE_MAX : STEPS_FOLDED));
}

/** 一番下へ流れる時間（ms）。近いと短く、遠くても 0.9 秒まで */
export function glideMs(dist: number) {
  return Math.round(Math.min(900, Math.max(350, 300 + Math.sqrt(Math.max(0, dist)) * 8)));
}

/** 出だしと着地がなめらかな進み方（0〜1 → 0〜1） */
export function glideEase(p: number) {
  const t = Math.min(1, Math.max(0, p));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
