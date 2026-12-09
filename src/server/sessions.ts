// セッション。Claude Code は plasmod-bridge、Hermes のエージェント（ハブ・経理エージェント…）は Hermes の API サーバーにつなぐ。
import type { ChatMessage, HermesApproval, TaskDetail, HermesMessage, HistoryCursor, MediaItem, OlderPage, SessionInfo, SessionView } from "../shared/types";
import { isOwnMessage } from "../shared/messages";
import { CLAUDE_AGENT, type RuntimeKind } from "../shared/types";
import { hermesApprovalCard, permissionCard } from "./model";
import type { BridgeClient } from "./bridge";
import type { SessionMark } from "./store";
import { hermesUrl, mediaKind, mediaName, devUrl } from "./media";

export interface HermesEndpoint {
  /** 例: http://127.0.0.1:8642（default）、http://127.0.0.1:8642/p/ritz（名前付きプロファイル） */
  url: string;
  key: string;
}

const toMs = (v: unknown): number => {
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n)) return toMs(n);
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
};

const listOf = (body: unknown, ...keys: string[]): Record<string, unknown>[] => {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  const o = (body ?? {}) as Record<string, unknown>;
  for (const k of keys) if (Array.isArray(o[k])) return o[k] as Record<string, unknown>[];
  return [];
};

/** メンション（<@123>）や「📱」の印を外した、読める題名 */
export const cleanTitle = (t: string): string =>
  t.replace(/<[@#][!&]?\d+>/g, "").replace(/^\s*📱\s*/, "").replace(/\s+/g, " ").trim() || "（無題）";

/** content は文字列か、[{type:"text", text}] の配列 */
export const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((p) => (typeof p === "string" ? p : (p as { text?: string }).text ?? ((p as { type?: string }).type === "image_url" ? "[image]" : "")))
      .filter(Boolean)
      .join("\n");
  return "";
};

/**
 * Hermes の返事から、写真・ファイルの指定を取り出す。
 *  - `MEDIA:/path/to/file.png`（Hermes がファイルを返すときの書き方。1行まるごと、または文中）
 *  - 自分が添付したときに本文の末尾に付けた `[添付ファイル]` の行
 * 取り出した分は本文から消す。パスの検査は仲介でやる（ここでは形だけ）
 */
export function extractMedia(text: string): { text: string; paths: string[] } {
  const paths: string[] = [];
  const clean = (p: string) => p.trim().replace(/^[`"']+|[`"']+$/g, "");
  let out = text.replace(/^[ \t]*MEDIA:[ \t]*[`"']?(\/[^\n]+?)[ \t]*$/gm, (_, p: string) => (paths.push(clean(p)), ""));
  out = out.replace(/MEDIA:(\/[^\s`"')]+)/g, (_, p: string) => (paths.push(clean(p)), ""));
  out = out.replace(/\n*\[添付ファイル\]\n((?:\/[^\n]+\n?)+)\s*$/, (_, block: string) => (paths.push(...block.trim().split("\n").map(clean)), ""));
  out = out.replace(/\[\[audio_as_voice\]\]/g, "");
  return { text: out.replace(/\n{3,}/g, "\n\n").trim(), paths: [...new Set(paths)] };
}

/** API の添付の欄（文字列のパス、または {path, name} の配列）から、パスだけ拾う */
function attachedPaths(m: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ["attachments", "media", "files"]) {
    const v = m[k];
    if (!Array.isArray(v)) continue;
    for (const a of v) {
      const p = typeof a === "string" ? a : String((a as { path?: string }).path ?? "");
      if (p.startsWith("/")) out.push(p);
    }
  }
  return out;
}

export function mediaOf(paths: string[]): MediaItem[] {
  return paths.map((p) => ({ name: mediaName(p), url: hermesUrl(p), kind: mediaKind(p) }));
}

// ---- 途中経過（道具を使った記録）を、読める言い回しにする ----
// 動詞は Hermes の locales/ja.yaml の display.verb、引数の取り方は agent/display.py の _PRIMARY_ARGS に合わせる
const TOOL_VERB: Record<string, string> = {
  web_search: "ウェブを検索中", web_extract: "読み込み中", browser_navigate: "ブラウズ中", browser_click: "クリック中", browser_type: "入力中",
  read_file: "読み込み中", write_file: "書き込み中", patch: "編集中", search_files: "ファイルを検索中", terminal: "実行中",
  execute_code: "コードを実行中", image_generate: "画像を生成中", video_generate: "動画を生成中", text_to_speech: "音声を生成中",
  vision_analyze: "画像を確認中", session_search: "過去のセッションを検索中", skill_view: "スキルを読み込み中", skills_list: "スキルを一覧表示中",
  skill_manage: "スキルを更新中", delegate_task: "委任中", cronjob_manage: "スケジュール設定中", clarify: "質問中", memory: "メモリを更新中",
  todo_list: "タスクを更新中",
};
const PRIMARY_ARG: Record<string, string> = {
  terminal: "command", web_search: "query", web_extract: "urls", read_file: "path", write_file: "path", patch: "path",
  search_files: "pattern", browser_navigate: "url", browser_type: "text", image_generate: "prompt", text_to_speech: "text",
  vision_analyze: "question", skill_view: "name", execute_code: "code", delegate_task: "goal", skill_manage: "name",
};
const FALLBACK_ARGS = ["query", "text", "command", "path", "name", "prompt", "code", "goal", "url", "id"];
/** 引数を出さないもの（中身が長い・見せても意味がない） */
const NO_PREVIEW = new Set(["skills_list", "session_search", "memory", "todo_list", "execute_code", "clarify"]);

const oneLine = (v: unknown, max = 80): string => {
  const t = String(Array.isArray(v) ? (v[0] ?? "") : (v ?? "")).split("\n")[0].replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const argsOf = (raw: unknown): Record<string, unknown> => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }
  return {};
};

/** 道具の呼び出し1つを「ウェブを検索中: 平遥古城」のような1行にする。MCP は「サーバー名: 道具名」 */
export function toolLabel(name: string, rawArgs: unknown): string {
  const args = argsOf(rawArgs);
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
  const verb = TOOL_VERB[name] ?? (mcp ? `${mcp[1].charAt(0).toUpperCase()}${mcp[1].slice(1)}: ${mcp[2]}` : name);
  if (NO_PREVIEW.has(name)) return verb;
  const key = PRIMARY_ARG[name] ?? FALLBACK_ARGS.find((k) => k in args);
  const preview = key && key in args ? oneLine(name === "read_file" || name === "write_file" || name === "patch" ? String(args[key]).split("/").pop() : args[key]) : "";
  return preview ? `${verb}: ${preview}` : verb;
}

/** 記録の tool_calls（OpenAI 形式 {function: {name, arguments}}、または {name, arguments}）を1行ずつに */
const callLabels = (calls: unknown[]): string[] =>
  calls.map((c) => {
    const o = (c ?? {}) as { function?: { name?: string; arguments?: unknown }; name?: string; arguments?: unknown; args?: unknown };
    return toolLabel(String(o.function?.name ?? o.name ?? "tool"), o.function?.arguments ?? o.arguments ?? o.args);
  });

/** 途中経過を、直前が途中経過ならそこに足し、違えば新しく置く */
function pushSteps(out: HermesMessage[], steps: string[], at?: number) {
  if (!steps.length) return;
  const last = out.at(-1);
  if (last?.role === "steps") {
    last.steps = [...(last.steps ?? []), ...steps];
    if (at) last.at = at;
  } else out.push({ role: "steps", text: "", steps, ...(at ? { at } : {}) });
}

/** 最初に出す件数と、上にスクロールしたときに足す件数。Hermes は API の既定（最新の500件）が最初のページ */
const BRIDGE_FIRST = 60;
const BRIDGE_MAX = 500; // bridge の history は最新から最大500件しか返さない
const HERMES_FIRST = 500;
const TRANSCRIPT_MAX = 200_000;
const OLDER_PAGE = 100;
/** 最新の返事を探すときに読む件数（新しい方から。途中経過や知らせが続いても届く数） */
const LAST_REPLY_SCAN = 30;
/** 切り替えの一覧に出す1行目の長さの上限 */
const FIRST_LINE_MAX = 140;

/**
 * 返事の1行目を、一覧に出せる素の文にする。空行・コードの囲みの中は飛ばし、
 * 見出し・引用・箇条の印と、太字・コード・リンクの記号を外す
 */
export function firstLine(text: string): string {
  let fence = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence || !line || /^([-*_]\s*){3,}$/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue;
    const plain = line
      .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|`)/g, "")
      .trim();
    if (plain) return plain.length > FIRST_LINE_MAX ? `${plain.slice(0, FIRST_LINE_MAX - 1)}…` : plain;
  }
  return "";
}

/** 途中経過の最後がこれより新しければ、まだ作業中とみなす（カンバンなどから始まったターン） */
const STEPS_FRESH_MS = 10 * 60_000;

/** 進行中のターン（ストリームで受けている途中の内容） */
/** Hermes の approvals.timeout の既定（5分）。過ぎると Hermes 側で拒否になる */
const APPROVAL_TTL_MS = 300_000;

/**
 * Hermes が API からのターンを受け付けるセッションの始まり（gateway/session_api_turn.py の admit_api_steps）。
 * これ以外（kanban・cron・telegram など）で始まったセッションに送ると permission_denied で断られる
 */
const API_SOURCES = new Set(["api_server", "bot_room"]);

/** ここから送れないセッションなら、その理由。始まりが分からない（古い版）ときは送ってみる */
export function sendBlockedReason(source: string | undefined): string | null {
  if (!source || API_SOURCES.has(source)) return null;
  if (source === "kanban")
    return "カンバンのカードのセッションなので、ここからは指示を送れない（Hermes が受け付けない）。追加の指示は、カードの画面から送ると担当への新しいカードになる";
  return `${source} から始まったセッションなので、ここからは指示を送れない（Hermes が受け付けない）`;
}

/**
 * 承認の返事の本文。canonical モードの Hermes は request_id・execution_generation・choice の3つちょうどを求める（#101）。
 * 旧モードは知らないキーを無視するので、届いたものは常に付ける
 */
export function approvalBody(choice: "once" | "deny", requestId?: string, executionGeneration?: number): Record<string, unknown> {
  return {
    choice,
    ...(requestId ? { request_id: requestId } : {}),
    ...(typeof executionGeneration === "number" ? { execution_generation: executionGeneration } : {}),
  };
}

/** ストリームの error イベントの中身を、読める1行に */
function streamError(data: Record<string, unknown>): string {
  const e = data.error;
  const raw =
    e && typeof e === "object"
      ? String((e as Record<string, unknown>).message ?? (e as Record<string, unknown>).code ?? JSON.stringify(e))
      : String(e ?? data.message ?? data.detail ?? data.code ?? "error");
  return /permission_denied/.test(raw) ? `このセッションには、ここからは送れない（Hermes が断った: ${raw}）` : raw;
}

/** 送ったあと、Hermes が受け付けたか（最初のイベント）をこの時間だけ待つ。断られるときはすぐ error が来る */
const ACCEPT_WAIT_MS = 3000;

/** 作業中に順番待ちにできる発言の数（セッションごと） */
const QUEUE_MAX = 10;

interface LiveTurn {
  input: string;
  text: string;
  tools: string[];
  status: "running" | "done" | "failed";
  error?: string;
  at: number;
}

/** 画面に出す文は短く切る。判定は body 全文で行う（Hermes の JSON は日本語が \uXXXX になるので、切った文では後ろの理由が読めない） */
class HermesHttpError extends Error {
  constructor(where: string, readonly status: number, readonly body: string) {
    super(`${where}: HTTP ${status} ${body.slice(0, 200)}`);
  }
}

/** カンバンの通知として疑う発言（"[kanban] Task <id> <状態>." の1行目）の、見分けに使う中身 */
interface KanbanClaim {
  taskId: string;
  title: string;
  /** 発言の時刻（ms）。分からなければ 0 */
  at: number;
  /** 通知として扱わないとき、元の本文に戻す */
  original: string;
  /** Hermes 本体が内部通知の印（display_kind）を付けていたか。付いていれば通知のままにする */
  internal: boolean;
}

/** 通知の時刻と、カンバンの出来事の時刻の許容差。通知は出来事の直後に届く */
const KANBAN_EVENT_BEFORE_MS = 10 * 60_000;
const KANBAN_EVENT_AFTER_MS = 60_000;

/** 本文が「カンバンの通知の形」か。形だけでは決めない（本人が打てる）ので、実在の確認は verifyKanban */
function kanbanClaim(text: string, at: number, internal: boolean): KanbanClaim | null {
  const m = /^\[kanban\] Task (\S+) [^\n]*\.\nTitle: ([^\n]*)/.exec(text);
  return m ? { taskId: m[1], title: m[2].trim(), at, original: text, internal } : null;
}

/** カードから「〇〇と話す」で送る最初の発言（web の talkText）。画面で中央の札にするための見分け */
export function isTalkText(text: string): boolean {
  const first = text.split("\n", 1)[0] ?? "";
  return first.endsWith("（相談）") && text.includes("Plasmod のカードについて相談したいです。");
}

export class HermesApi {
  /**
   * カンバンのカードの詳細を引く口（index.ts で仲介につなぐ）。
   * 通知の形の発言が本当にカンバンから来たかを、カードの実在・題名・出来事の時刻で確かめるのに使う。無ければ全部「本人の発言」のまま
   */
  static kanbanTask: ((id: string) => Promise<TaskDetail>) | null = null;
  private kanbanChecked = new Map<string, boolean>();

  /** 形が通知でも、カードが実在し、題名が合い、近い時刻に出来事があるものだけをカンバンの通知と認める */
  private async verifyKanban(c: KanbanClaim): Promise<boolean> {
    const key = `${c.taskId}\n${c.at}\n${c.title}`;
    const hit = this.kanbanChecked.get(key);
    if (hit !== undefined) return hit;
    let ok = false;
    try {
      const d = HermesApi.kanbanTask ? await HermesApi.kanbanTask(c.taskId) : null;
      ok =
        !!d &&
        d.task.title.trim() === c.title &&
        c.at > 0 &&
        d.events.some((e) => {
          const t = toMs(e.created_at);
          return t >= c.at - KANBAN_EVENT_BEFORE_MS && t <= c.at + KANBAN_EVENT_AFTER_MS;
        });
    } catch {
      ok = false; // 確かめられないときは、本人の発言として出す
    }
    if (this.kanbanChecked.size > 500) this.kanbanChecked.clear();
    this.kanbanChecked.set(key, ok);
    return ok;
  }

  private claims = new WeakMap<HermesMessage, KanbanClaim>();

  constructor(
    readonly profile: string,
    private ep: HermesEndpoint,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetchFn(`${this.ep.url}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.ep.key}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    if (!res.ok) throw new HermesHttpError(`Hermes(${this.profile}) ${path}`, res.status, await res.text());
    return res;
  }

  async list(): Promise<SessionInfo[]> {
    // cron の回が多い（1日4回など）ので、省いても会話が残るよう多めに取る
    const body = await (await this.call("/api/sessions?limit=60")).json();
    return listOf(body, "sessions", "data", "items").map((s) => {
      const id = String(s.id ?? s.session_id);
      return {
        agent: this.profile,
        id,
        title: cleanTitle(String(s.title ?? s.name ?? "")),
        last: toMs(s.updated_at ?? s.last_active ?? s.last_message_at ?? s.started_at ?? s.created_at),
        alive: true,
        working: false,
        // source が返ってこない版でも、cron の回の id は「cron_<ジョブ>_<日時>」
        cron: s.source === "cron" || id.startsWith("cron_"),
        ...(typeof s.source === "string" && s.source ? { source: s.source } : {}),
      };
    });
  }

  async messages(id: string): Promise<HermesMessage[]> {
    return (await this.page(id)).messages;
  }

  /**
   * 履歴の1ページ。limit を渡すと新しい方から offset 件飛ばして limit 件（並びは古い順）。渡さなければ Hermes の既定（最新の500件）。
   * before を渡すと、それより前の id だけにする（読んでいる間に新しい発言が来て offset がずれても重ならない）
   */
  async page(id: string, opts: { limit?: number; offset?: number; before?: number } = {}): Promise<{ messages: HermesMessage[]; raw: number; oldest: number | null }> {
    const q = new URLSearchParams({ inline_images: "false" });
    if (opts.limit) {
      q.set("limit", String(opts.limit));
      q.set("offset", String(opts.offset ?? 0));
      q.set("order", "latest");
    }
    const body = await (await this.call(`/api/sessions/${encodeURIComponent(id)}/messages?${q}`)).json();
    let rows = listOf(body, "messages", "data", "items");
    const raw = rows.length;
    if (opts.before !== undefined) rows = rows.filter((m) => !(typeof m.id === "number" && m.id >= opts.before!));
    const ids = rows.map((m) => m.id).filter((v): v is number => typeof v === "number");
    const messages = this.toMessages(rows);
    // 履歴の最初まで届いているときだけ、最初の発言が定期実行の指示かを見る（途中のページには最初の発言が無い）
    const atStart = opts.offset === undefined || !opts.limit || rows.length < opts.limit;
    if (atStart && id.startsWith("cron_")) {
      const first = messages.find((m) => m.role === "user" && !m.notice);
      if (first) Object.assign(first, { notice: true, noticeFrom: "cron" as const });
    }
    await Promise.all(
      messages.map(async (m) => {
        const c = this.claims.get(m);
        if (!c || (await this.verifyKanban(c))) return;
        // 通知の形をしているだけで、カンバンの記録に裏づけがない（本人が打った可能性）。本人の発言のまま出す
        m.text = c.original;
        delete m.noticeFrom;
        if (!c.internal) delete m.notice;
      }),
    );
    return { messages, raw, oldest: ids.length ? Math.min(...ids) : null };
  }

  private toMessages(rows: Record<string, unknown>[]): HermesMessage[] {
    const out: HermesMessage[] = [];
    for (const m of rows) {
      const role = String(m.role ?? "assistant");
      if (role !== "user" && role !== "assistant") continue; // tool（道具の結果）は出さない
      const x = extractMedia(textOf(m.content ?? m.text));
      const media = mediaOf([...new Set([...x.paths, ...attachedPaths(m)])]);
      // カンバンの通知は role=user で届くが本人の発言ではない。形（"[kanban] Task … / Title: …"）だけでは本人が打てるので、
      // ここでは「疑い」を付けるだけにして、page() がカンバンの記録と突き合わせて確定する
      const internal = role === "user" && m.display_kind === "internal_notification";
      const claim = role === "user" ? kanbanClaim(x.text, toMs(m.timestamp ?? m.created_at), internal) : null;
      // 本人がカードから送った相談の最初の発言。本人の発言だが、右寄せの長い吹き出しにせず中央の札で出す
      const talk = role === "user" && !claim && !internal && isTalkText(x.text);
      const notice = !!claim || internal || talk;
      if (x.text || media.length) {
        const msg: HermesMessage = { role, text: claim ? x.text.replace(/^\[kanban\] /, "") : x.text, ...(notice ? { notice: true } : {}), ...(claim ? { noticeFrom: "kanban" as const } : talk ? { noticeFrom: "talk" as const } : {}), ...(media.length ? { media } : {}) };
        if (claim) this.claims.set(msg, claim);
        out.push(msg);
      }
      if (role === "assistant" && Array.isArray(m.tool_calls)) pushSteps(out, callLabels(m.tool_calls), toMs(m.timestamp ?? m.created_at) || undefined);
    }
    return out;
  }

  async create(title: string): Promise<string> {
    // Hermes は題名の重複を許さない（400 invalid_title "already in use"）。カードから話すときは1行目が毎回同じなので、#2・#3… を付けて取り直す
    let res: Response | null = null;
    for (let n = 1; !res; n++) {
      const t = n === 1 ? title : `${title} #${n}`;
      try {
        res = await this.call("/api/sessions", { method: "POST", body: JSON.stringify({ title: t }) });
      } catch (e) {
        if (n >= 20 || !(e instanceof HermesHttpError && e.status === 400 && /already in use/.test(e.body))) throw e;
      }
    }
    const body = (await res.json()) as Record<string, unknown>;
    const s = (body.session ?? body) as Record<string, unknown>;
    const id = s.id ?? s.session_id;
    if (!id) throw new Error(`Hermes(${this.profile}) がセッションの ID を返さなかった`);
    return String(id);
  }

  /** 承認待ちに答える。once=今回だけ許可 / deny=拒否 */
  async answerApproval(runId: string, choice: "once" | "deny", requestId?: string, executionGeneration?: number): Promise<void> {
    await this.call(`/v1/runs/${encodeURIComponent(runId)}/approval`, {
      method: "POST",
      body: JSON.stringify(approvalBody(choice, requestId, executionGeneration)),
    });
  }

  /** 1ターン流す。SSE を読みながら onEvent を呼ぶ */
  async chatStream(id: string, input: string, onEvent: (event: string, data: Record<string, unknown>) => void): Promise<void> {
    const res = await this.call(`/api/sessions/${encodeURIComponent(id)}/chat/stream`, {
      method: "POST",
      body: JSON.stringify({ input }),
      headers: { Accept: "text/event-stream" },
    });
    if (!res.body) throw new Error("ストリームが空");
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let event = "message";
    let data = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (line === "") {
          if (data) {
            let parsed: Record<string, unknown> = {};
            try {
              parsed = JSON.parse(data);
            } catch {
              parsed = { text: data };
            }
            onEvent(String(parsed.type ?? event), parsed);
          }
          event = "message";
          data = "";
        } else if (line.startsWith(":")) {
          // keepalive
        } else if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += (data ? "\n" : "") + line.slice(5).trimStart();
      }
    }
  }
}

const toChat = (m: Record<string, unknown>, thread = ""): ChatMessage => ({
  id: String(m.id ?? ""),
  author: (["owner", "dev", "system", "other"].includes(String(m.author)) ? m.author : "other") as ChatMessage["author"],
  via: m.via ? String(m.via) : null,
  content: String(m.content ?? ""),
  attachments: Array.isArray(m.attachments) ? m.attachments.map(String) : [],
  // bridge が記録したファイル（パスは bridge の中だけ。ここには名前と大きさだけ届く）
  ...(Array.isArray(m.media) && m.media.length
    ? {
        media: (m.media as { name?: string; size?: number }[]).map((f, i) => ({
          name: String(f.name ?? "file"),
          url: devUrl(thread, String(m.id ?? ""), i),
          kind: mediaKind(String(f.name ?? "")),
          ...(typeof f.size === "number" ? { size: f.size } : {}),
        })),
      }
    : {}),
  at: toMs(m.at),
});

/** エージェントを動かす仕組み。できることの違いは RUNTIME_CAPS（shared/types）で宣言する */
export interface AgentRuntime {
  readonly kind: RuntimeKind;
  list(agent: string): Promise<SessionInfo[]>;
  view(agent: string, id: string): Promise<SessionView>;
  transcript(agent: string, id: string): Promise<string>;
  older(agent: string, id: string, before: string, offset?: number): Promise<OlderPage>;
  /** いちばん新しい返事の本文（無ければ空）。切り替えの一覧に1行目を出す */
  lastReply(agent: string, id: string): Promise<string>;
  /** body は空でない本文 */
  send(agent: string, id: string | null, body: string, files: { name: string; data: Uint8Array }[]): Promise<string>;
  stop?(agent: string, id: string): Promise<void>;
}

/** Claude Code（plasmod-bridge 経由。セッションは端末のまま見せる） */
export class ClaudeCodeRuntime implements AgentRuntime {
  readonly kind = "claude-code" as const;
  /** スレッドごとの会話。最初に開いたときに履歴を取り、あとは bridge が流す発言を足す */
  private chats = new Map<string, ChatMessage[]>();
  /** 今の bridge が history に答えない（古い）とき。つなぎ直すまで聞かない */
  private noHistory: string | null = null;

  constructor(
    private bridge: BridgeClient,
    private reply: (agent: string, session: string, text: string) => void,
  ) {
    bridge.onChat((thread, m) => {
      const msg = toChat(m, thread);
      if (msg.author === "dev" && msg.content.trim()) this.reply(CLAUDE_AGENT, thread, msg.content);
      const list = this.chats.get(thread);
      if (!list) return; // まだ開いていないスレッドは、開いたときに履歴を取る
      if (!list.some((x) => x.id === msg.id)) list.push(msg);
      if (list.length > 200) list.splice(0, list.length - 200);
    });
    // つなぎ直したら、取りこぼしがあるかもしれないので履歴から取り直す
    bridge.onChange(() => {
      if (!bridge.connected) {
        this.chats.clear();
        this.noHistory = null;
      }
    });
  }

  private async chat(thread: string): Promise<{ messages?: ChatMessage[]; chatError?: string }> {
    const cached = this.chats.get(thread);
    if (cached) return { messages: cached };
    if (this.noHistory) return { chatError: this.noHistory };
    try {
      const r = await this.bridge.request({ type: "history", thread, limit: BRIDGE_FIRST }, 4000);
      const list = ((r.messages as Record<string, unknown>[]) ?? []).map((m) => toChat(m, thread));
      this.chats.set(thread, list);
      return { messages: list };
    } catch (e) {
      // 古い bridge では履歴が取れない（答えないか「知らない操作」）。画面だけで表示する
      const msg = e instanceof Error ? e.message : String(e);
      if (/返事がない|知らない操作/.test(msg)) this.noHistory = msg;
      return { chatError: msg };
    }
  }

  async list(): Promise<SessionInfo[]> {
      const r = await this.bridge.request({ type: "list_sessions" });
      const asking = new Set(this.bridge.requests().map((p) => p.thread));
      return ((r.sessions as Record<string, unknown>[]) ?? []).map((s) => {
        const waiting = asking.has(String(s.thread));
        return {
          agent: CLAUDE_AGENT,
          id: String(s.thread),
          title: cleanTitle(String(s.title ?? "")),
          last: toMs(s.last),
          alive: !!s.alive,
          // 承認待ちは作業中ではない
          working: !!s.working && !waiting,
          ...(waiting ? { waiting } : {}),
        };
      });
      }

  async lastReply(_agent: string, id: string): Promise<string> {
    const { messages } = await this.chat(id);
    return messages?.findLast((m) => m.author === "dev" && m.content.trim())?.content ?? "";
  }

  async view(_agent: string, id: string): Promise<SessionView> {
      const [r, chat] = await Promise.all([this.bridge.request({ type: "pane", thread: id }), this.chat(id)]);
      const first = chat.messages?.[0];
      const cursor: HistoryCursor | undefined = first ? { before: first.id, more: chat.messages!.length >= BRIDGE_FIRST } : undefined;
      const ask = this.bridge.requests().find((p) => p.thread === id);
      const card = ask && permissionCard(ask);
      return { kind: "terminal", text: String(r.text ?? ""), alive: !!r.alive, working: !!r.working && !ask, ...(card ? { approval: { key: card.key, title: card.title, body: card.body } } : {}), ...chat, ...(cursor ? { cursor } : {}) };
      }

  async transcript(_agent: string, id: string): Promise<string> {
    let lines: string[];
      const r = await this.bridge.request({ type: "history", thread: id, limit: BRIDGE_MAX }, 8000);
      lines = ((r.messages as Record<string, unknown>[]) ?? []).filter((m) => m.author !== "system").map((m) => String(m.content ?? ""));
    
    return lines.filter(Boolean).join("\n").slice(-TRANSCRIPT_MAX);
    }

  async older(_agent: string, id: string, before: string): Promise<OlderPage> {
      const r = await this.bridge.request({ type: "history", thread: id, limit: BRIDGE_MAX }, 8000);
      const list = ((r.messages as Record<string, unknown>[]) ?? []).map((m) => toChat(m, id));
      const at = list.findIndex((m) => m.id === before);
      if (at < 0) return { messages: [], cursor: { before, more: false, capped: list.length >= BRIDGE_MAX } };
      const start = Math.max(0, at - OLDER_PAGE);
      const page = list.slice(start, at);
      return { messages: page, cursor: { before: page[0]?.id ?? before, more: start > 0, ...(start === 0 && list.length >= BRIDGE_MAX ? { capped: true } : {}) } };
      }

  async send(_agent: string, id: string | null, body: string, files: { name: string; data: Uint8Array }[]): Promise<string> {
      const att = files.map((f) => ({ name: f.name, data: Buffer.from(f.data).toString("base64") }));
      const r = await this.bridge.request({ type: "send", text: body, ...(id ? { thread: id } : {}), ...(att.length ? { files: att } : {}) }, 60_000);
      return String(r.thread);
      }

  async stop(_agent: string, id: string) {
    await this.bridge.request({ type: "stop", thread: id });
  }
}

/** Hermes（HTTP の API。ターンはストリームで受ける） */
export class HermesRuntime implements AgentRuntime {
  readonly kind = "hermes" as const;
  private live = new Map<string, LiveTurn>();
  /** 承認待ち。ターンが終わる・答える・時間切れで消える */
  private approvals = new Map<string, HermesApproval>();
  private approvalSeq = 0;

  constructor(
    private hermes: Map<string, HermesApi>,
    private onChange: () => void,
    private reply: (agent: string, session: string, text: string) => void,
    /** エージェントに渡すファイルを置いて、置いた先のパスを返す（仲介の put-file）。無ければ送れない */
    private putFiles: ((files: { name: string; data: Uint8Array }[]) => Promise<string[]>) | null,
  ) {}

  has(agent: string) {
    return this.hermes.has(agent);
  }

  ids() {
    return [...this.hermes.keys()];
  }

  async list(agent: string): Promise<SessionInfo[]> {
    const waiting = new Set(this.pendingApprovals().filter((a) => a.agent === agent).map((a) => a.session));
    const list = await this.api(agent).list();
    this.listedAt.set(agent, Date.now());
    for (const s of list) if (s.source) this.sources.set(`${agent}:${s.id}`, s.source);
    return waiting.size ? list.map((s) => (waiting.has(s.id) ? { ...s, working: false, waiting: true } : s)) : list;
    }

  /** セッションの始まり（一覧で覚えたもの）。覚えていなければ一覧を取り直す（しばらくは取り直さない） */
  private sources = new Map<string, string>();
  private listedAt = new Map<string, number>();
  private async sourceOf(agent: string, id: string): Promise<string | undefined> {
    const key = `${agent}:${id}`;
    if (!this.sources.has(key) && Date.now() - (this.listedAt.get(agent) ?? 0) > 30_000) await this.list(agent).catch(() => {});
    return this.sources.get(key);
  }

  /** 今答えられる承認待ち（時間切れのものは Hermes 側で拒否になっているので出さない） */
  pendingApprovals(now = Date.now()): HermesApproval[] {
    return [...this.approvals.values()].filter((a) => now - a.createdAt < APPROVAL_TTL_MS);
  }

  async answerApproval(id: string, choice: "once" | "deny"): Promise<void> {
    const a = this.approvals.get(id);
    if (!a || Date.now() - a.createdAt >= APPROVAL_TTL_MS) throw new Error("この承認待ちはもう終わっている");
    await this.api(a.agent).answerApproval(a.runId, choice, a.requestId, a.executionGeneration);
    this.approvals.delete(id);
    this.onChange();
  }

  private addApproval(agent: string, session: string, data: Record<string, unknown>) {
    const a: HermesApproval = {
      id: `${Date.now().toString(36)}-${++this.approvalSeq}`,
      agent,
      session,
      runId: String(data.run_id ?? ""),
      ...(data.request_id ? { requestId: String(data.request_id) } : {}),
      ...(typeof data.execution_generation === "number" ? { executionGeneration: data.execution_generation } : {}),
      command: String(data.command ?? ""),
      description: String(data.description ?? ""),
      createdAt: Date.now(),
    };
    if (!a.runId) return console.error("approval.request に run_id が無い", agent, session);
    this.approvals.set(a.id, a);
    this.onChange();
    // 時間切れ: Hermes 側で拒否になる（勝手に進まない）。カードを消して、そのことを知らせる
    setTimeout(() => {
      if (!this.approvals.has(a.id)) return;
      this.approvals.delete(a.id);
      this.onChange();
      this.reply(agent, session, `⏱ 承認の期限が切れたので、実行していない: ${a.description || a.command}`.slice(0, 300));
    }, APPROVAL_TTL_MS + 1000).unref?.();
  }

  private clearApprovals(agent: string, session: string) {
    for (const [id, a] of this.approvals) if (a.agent === agent && a.session === session) this.approvals.delete(id);
  }

  private api(agent: string): HermesApi {
    const a = this.hermes.get(agent);
    if (!a) throw new Error(`${agent} のセッションはつながっていない（PLASMOD_HERMES_API に無い）`);
    return a;
  }

  async view(agent: string, id: string): Promise<SessionView> {
    const [pg, source] = await Promise.all([this.api(agent).page(id), this.sourceOf(agent, id)]);
    const blocked = sendBlockedReason(source);
    const messages = pg.messages;
    const cursor: HistoryCursor | undefined = pg.oldest !== null ? { before: String(pg.oldest), offset: pg.raw, more: pg.raw >= HERMES_FIRST } : undefined;
    const live = this.live.get(`${agent}:${id}`);
    const tail = messages.at(-1);
    // カンバンなどから始まったターンも、途中経過が新しいうちは作業中に見せる
    const busy = tail?.role === "steps" && !!tail.at && Date.now() - tail.at < STEPS_FRESH_MS;
    if (live && live.status !== "running" && Date.now() - live.at > 120_000) this.live.delete(`${agent}:${id}`);
    // ストリーム中のターンは、履歴にまだ載っていないので後ろに足す
    // Hermes は走り出した時点で発言を履歴に書くことがある。そのときは発言を二重に足さない（最後の発言が同じなら載っている）
    const u = live && extractMedia(live.input);
    const lastUser = messages.findLastIndex(isOwnMessage);
    const inHistory = !!u && lastUser >= 0 && messages[lastUser].text.trim() === u.text.trim();
    if (live && u && (live.status === "running" || !inHistory)) {
      if (!inHistory) messages.push({ role: "user", text: u.text, ...(u.paths.length ? { media: mediaOf(u.paths) } : {}) });
      // 途中経過と途中の返事は、履歴にまだ返事が載っていないときだけ足す
      // （途中経過は Hermes が道具を使うたびに記録へ書くので、記録にまだ無い分だけ）
      const after = inHistory ? messages.slice(lastUser + 1) : [];
      const answered = after.some((m) => m.role === "assistant" && m.text);
      if (!answered) pushSteps(messages, live.tools.slice(after.reduce((n, m) => n + (m.steps?.length ?? 0), 0)));
      if (!answered && live.text) {
        const a = extractMedia(live.text);
        messages.push({ role: "assistant", text: a.text, ...(a.paths.length ? { media: mediaOf(a.paths) } : {}) });
      }
    }
    const approval = this.pendingApprovals().find((a) => a.agent === agent && a.session === id);
    const card = approval && hermesApprovalCard(approval);
    const queued = this.queues.get(`${agent}:${id}`)?.map((b) => extractMedia(b).text);
    return { kind: "chat", messages, alive: true, working: !approval && (live?.status === "running" || (!live && busy)), error: live?.error, ...(cursor ? { cursor } : {}), ...(card ? { approval: { key: card.key, title: card.title, body: card.body } } : {}), ...(blocked ? { sendBlocked: blocked } : {}), ...(queued?.length ? { queued } : {}) };
    }

  async lastReply(agent: string, id: string): Promise<string> {
    // 返している途中なら、その途中の返事
    const live = this.live.get(`${agent}:${id}`);
    if (live?.status === "running" && live.text.trim()) return extractMedia(live.text).text;
    const pg = await this.api(agent).page(id, { limit: LAST_REPLY_SCAN });
    return pg.messages.findLast((m) => m.role === "assistant" && m.text.trim())?.text ?? "";
  }

  async transcript(agent: string, id: string): Promise<string> {
    let lines: string[];
      const pg = await this.api(agent).page(id, { limit: HERMES_FIRST });
      lines = pg.messages.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.text);
    
    return lines.filter(Boolean).join("\n").slice(-TRANSCRIPT_MAX);
    }

  async older(agent: string, id: string, before: string, offset = 0): Promise<OlderPage> {
    const b = Number(before);
    if (!Number.isFinite(b)) throw new Error("before が数でない");
    const pg = await this.api(agent).page(id, { limit: OLDER_PAGE, offset, before: b });
    return { messages: pg.messages, cursor: { before: String(pg.oldest ?? b), offset: offset + pg.raw, more: pg.raw >= OLDER_PAGE } };
    }

  async send(agent: string, id: string | null, body: string, files: { name: string; data: Uint8Array }[]): Promise<string> {
    const api = this.api(agent);
    // 送れないと分かっている相手には送らない（送ると黙って捨てられていた #99）
    const blocked = id ? sendBlockedReason(await this.sourceOf(agent, id)) : null;
    if (blocked) throw new Error(blocked);
    if (files.length) {
      if (!this.putFiles) throw new Error("Hermes のエージェントにファイルを送る仲介が設定されていない");
      const paths = await this.putFiles(files);
      body += "\n\n[添付ファイル]\n" + paths.join("\n");
    }
    const sid = id ?? (await api.create(body.split("\n")[0].slice(0, 60)));
    const key = `${agent}:${sid}`;
    // 作業中に届いた発言は順番待ちにして、今のターンが終わったら1つずつ送る（Hermes の /busy queue と同じ動き）
    if (this.live.get(key)?.status === "running") {
      const q = this.queues.get(key) ?? [];
      if (q.length >= QUEUE_MAX) throw new Error(`順番待ちがいっぱい（${QUEUE_MAX}件）。今のターンが終わるのを待ってから送ってください`);
      q.push(body);
      this.queues.set(key, q);
      this.onChange();
      return sid;
    }
    const refused = await this.start(agent, sid, body);
    if (refused !== null) throw new Error(refused);
    return sid;
  }

  /** 順番待ちの発言（セッションごと）。サーバーを再起動すると消える */
  private queues = new Map<string, string[]>();

  /** 順番待ちの次を送る。断られたら知らせて、さらに次へ */
  private drain(agent: string, sid: string) {
    const key = `${agent}:${sid}`;
    const q = this.queues.get(key);
    const next = q?.shift();
    if (q && !q.length) this.queues.delete(key);
    if (next === undefined) return;
    void this.start(agent, sid, next).then((refused) => {
      if (refused === null) return;
      this.reply(agent, sid, `⚠ 順番待ちの発言を送れなかった: ${refused}`.slice(0, 300));
      this.drain(agent, sid);
    });
  }

  /** ターンを始める。Hermes が受け付けたら null、断ったらその理由 */
  private async start(agent: string, sid: string, body: string): Promise<string | null> {
    const api = this.api(agent);
    const key = `${agent}:${sid}`;
    const turn: LiveTurn = { input: body, text: "", tools: [], status: "running", at: Date.now() };
    this.live.set(key, turn);
    // Hermes が受け付けたか。最初のイベントで決まる（断るときは最初に error が来る）。来なければ ACCEPT_WAIT_MS で受け付けたとみなす
    let settle!: (err: string | null) => void;
    let accepted: boolean | null = null;
    const admission = new Promise<string | null>((resolve) => {
      settle = (err) => {
        if (accepted !== null) return;
        accepted = err === null;
        resolve(err);
      };
    });
    const timer = setTimeout(() => settle(null), ACCEPT_WAIT_MS);
    // ストリームは裏で受ける（画面は view を数秒おきに見る）
    void api
      .chatStream(sid, body, (event, data) => {
        if (event === "error") {
          // Hermes が断った・途中で落ちた（#99: 以前はこれを捨てていて、送信中のまま本文も消えていた）
          turn.status = "failed";
          turn.error = streamError(data);
          settle(turn.error);
          return;
        }
        settle(null);
        if (event === "assistant.delta") turn.text += String(data.delta ?? data.text ?? "");
        else if (event === "assistant.completed" && !turn.text) turn.text = String(data.text ?? data.content ?? "");
        else if (event === "tool.started") turn.tools.push(toolLabel(String(data.tool_name ?? data.name ?? data.tool ?? "tool"), data.args));
        else if (event === "approval.request") this.addApproval(agent, sid, data);
        else if (event === "run.failed" || event === "run.cancelled") {
          turn.status = "failed";
          turn.error = String(data.error ?? data.message ?? event);
        } else if (event === "run.completed") turn.status = "done";
      })
      .catch((e) => {
        turn.status = "failed";
        turn.error = e instanceof Error ? e.message : String(e);
      })
      .finally(() => {
        if (turn.status === "running") turn.status = "done";
        // 何のイベントも無く終わった: 失敗ならそれを返す
        settle(turn.status === "failed" ? (turn.error ?? "送れなかった") : null);
        clearTimeout(timer);
        turn.at = Date.now();
        this.clearApprovals(agent, sid);
        this.onChange();
        // 受け付けられなかった分は送信の失敗として返す（画面は「送れなかった」と再送を出す）。知らせは要らない
        if (!accepted) return;
        if (turn.status === "failed") this.reply(agent, sid, `⚠ うまくいかなかった: ${turn.error ?? ""}`);
        else if (turn.text.trim()) this.reply(agent, sid, extractMedia(turn.text).text);
        // 終わったら順番待ちの次へ
        this.drain(agent, sid);
      });
    const refused = await admission;
    clearTimeout(timer);
    if (refused !== null) {
      // 残しておくと view が「送った発言」として出してしまう。本文は画面の送れなかった吹き出しに残る
      if (this.live.get(key) === turn) this.live.delete(key);
      return refused;
    }
    return null;
    }
}

/** エージェントの動かし方ごとの窓口。エージェントの id を見て、hermes か claude-code に振り分ける */
export class SessionService {
  private hermesRt: HermesRuntime;
  private claude: ClaudeCodeRuntime | null;
  /** エージェントが返事をしたとき（Claude Code は発言ごと、Hermes はターンの終わり）。通知に使う */
  private replyListener: (agent: string, session: string, text: string) => void = () => {};

  constructor(
    private bridge: BridgeClient | null,
    hermes: Map<string, HermesApi>,
    onChange: () => void = () => {},
    /** 並べる順（小さいほど先）。プロファイルの設定順を渡す */
    private order: (id: string) => number = () => 0,
    putFiles: ((files: { name: string; data: Uint8Array }[]) => Promise<string[]>) | null = null,
    /** Claude Code の bridge を入れているか。入れていなければ一覧に出さない */
    private claudeEnabled: () => boolean = () => true,
  ) {
    const reply = (agent: string, session: string, text: string) => this.replyListener(agent, session, text);
    this.hermesRt = new HermesRuntime(hermes, onChange, reply, putFiles);
    this.claude = bridge ? new ClaudeCodeRuntime(bridge, reply) : null;
  }

  onReply(fn: (agent: string, session: string, text: string) => void) {
    this.replyListener = fn;
  }

  private rt(agent: string): AgentRuntime {
    // Claude Code を入れていなければ dev も Hermes のプロファイル（#28）
    if (agent !== CLAUDE_AGENT || !this.claudeEnabled()) return this.hermesRt;
    if (!this.claude) throw new Error("plasmod-bridge が設定されていない");
    return this.claude;
  }

  agents(): { id: string; available: boolean; runtime: RuntimeKind }[] {
    const claude = this.claudeEnabled();
    return [
      ...(claude ? [{ id: CLAUDE_AGENT, available: !!this.bridge?.connected, runtime: "claude-code" as const }] : []),
      // Claude Code と同じ id の Hermes プロファイルは、Claude Code を入れているときは出さない（同じ id が2つになる）
      ...this.hermesRt.ids().filter((id) => !(claude && id === CLAUDE_AGENT)).map((id) => ({ id, available: true, runtime: "hermes" as const })),
    ]
      .map((a, i) => ({ a, i }))
      .sort((x, y) => this.order(x.a.id) - this.order(y.a.id) || x.i - y.i)
      .map((x) => x.a);
  }

  async list(agent: string) {
    return this.rt(agent).list(agent);
  }
  async view(agent: string, id: string) {
    return this.rt(agent).view(agent, id);
  }
  /** 検索の索引に入れる本文（発言だけ。途中経過と知らせは入れない）。長い会話は新しい方を残す */
  async transcript(agent: string, id: string) {
    return this.rt(agent).transcript(agent, id);
  }
  /** 上にスクロールしたときの、前の会話。Claude Code は bridge の記録（最新の500件まで）、Hermes は100件ずつ */
  async older(agent: string, id: string, before: string, offset = 0) {
    return this.rt(agent).older(agent, id, before, offset);
  }
  /** いちばん新しい返事の1行目（切り替えの一覧に出す） */
  async lastLine(agent: string, id: string) {
    return firstLine(await this.rt(agent).lastReply(agent, id));
  }

  async send(agent: string, id: string | null, text: string, files: { name: string; data: Uint8Array }[] = []): Promise<string> {
    let body = text.trim();
    if (!body && !files.length) throw new Error("本文が空");
    if (!body) body = "（添付を送ります）";
    return this.rt(agent).send(agent, id, body, files);
  }

  async stop(agent: string, id: string) {
    const r = this.rt(agent);
    if (!r.stop) throw new Error("このエージェントのセッションは止められない");
    await r.stop(agent, id);
  }

  /** 今答えられる承認待ち（時間切れのものは Hermes 側で拒否になっているので出さない） */
  pendingApprovals(now = Date.now()) {
    return this.hermesRt.pendingApprovals(now);
  }
  answerApproval(id: string, choice: "once" | "deny") {
    return this.hermesRt.answerApproval(id, choice);
  }
}

/**
 * 一覧にピン・削除を当てる: 削除したものは外し、ピンのものを上に（ピンした新しい順）、ほかは元の並び。
 * ピンしたのに一覧（最新60件）から落ちたものは、覚えておいた題名で出す
 */
export function applyMarks(agent: string, list: SessionInfo[], marks: SessionMark[]): SessionInfo[] {
  const by = new Map(marks.map((m) => [m.id, m]));
  const seen = new Set(list.map((s) => s.id));
  // 付け替えた題名があればそれを出し、元の題名は originalTitle に
  const named = (s: SessionInfo, m: SessionMark | undefined): SessionInfo => (m?.rename ? { ...s, title: m.rename, originalTitle: s.title } : s);
  const kept = list
    .filter((s) => !by.get(s.id)?.hidden_at)
    .map((s) => {
      const m = by.get(s.id);
      return named(m?.pinned_at ? { ...s, pinnedAt: m.pinned_at } : s, m);
    });
  const lost = marks
    .filter((m) => m.pinned_at && !m.hidden_at && !seen.has(m.id))
    .map((m): SessionInfo => named({ agent, id: m.id, title: m.title || "（無題）", last: m.pinned_at!, alive: false, working: false, pinnedAt: m.pinned_at! }, m));
  const all = [...kept, ...lost];
  const pinned = all.filter((s) => s.pinnedAt).sort((a, b) => b.pinnedAt! - a.pinnedAt!);
  return [...pinned, ...all.filter((s) => !s.pinnedAt)];
}

/** PLASMOD_HERMES_API（JSON）: {"default": {"url": "...", "key": "..."}, "acct": {...}} */
export function parseHermesApi(raw: string): Map<string, HermesEndpoint> {
  const m = new Map<string, HermesEndpoint>();
  if (!raw) return m;
  try {
    const o = JSON.parse(raw) as Record<string, HermesEndpoint>;
    for (const [k, v] of Object.entries(o)) if (v?.url && v?.key) m.set(k, { url: v.url.replace(/\/$/, ""), key: v.key });
  } catch {
    console.warn("PLASMOD_HERMES_API が JSON として読めない");
  }
  return m;
}
