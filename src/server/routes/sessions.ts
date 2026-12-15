// セッション
import type { SessionInfo } from "../../shared/types";
import { Coalescer } from "../coalesce";
import { applyMarks } from "../sessions";
import { type ShareFile, checkFiles } from "../share";
import type { RouteContext } from "./context";
import { readForm } from "./form";

export function sessionsRoutes({ app, cfg, store, sessions }: RouteContext) {
  // ---- セッション ----
  const AGENT_RE = /^[a-z0-9_-]{1,32}$/;
  const fail = (e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) });
  // 一覧は端末・画面ごとに何度も（未読の判定・一覧・全員の一覧）問い合わせられる。同時の問い合わせを束ね、
  // 少しのあいだ使い回して、エージェント側（Hermes など）への問い合わせを端末の数に比例させない。
  // 並べ替え・ピン留め・削除（applyMarks）は使い回した結果の上に毎回かけるので、その操作はすぐ見える
  const lists = new Coalescer<SessionInfo[]>(cfg.sessionListTtlMs ?? 0);
  app.get("/api/sessions", (c) => c.json({ agents: sessions?.agents() ?? [] }));
  app.get("/api/sessions/:agent", async (c) => {
    if (!sessions || !AGENT_RE.test(c.req.param("agent"))) return c.json(fail("知らないエージェント"), 404);
    try {
      const agent = c.req.param("agent");
      const list = await lists.get(agent, () => sessions.list(agent));
      return c.json({ ok: true, sessions: applyMarks(agent, list, store.sessionMarks(agent)) });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  });
  // チャットの既読（端末をまたいで共有）。GET で取り、POST は大きいほうの時刻だけ残す
  app.get("/api/chat-seen", (c) => c.json({ ok: true, ...store.chatSeen() }));
  app.post("/api/chat-seen", async (c) => {
    const b = await c.req.json<{ agents?: unknown; sessions?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const clean = (v: unknown, re: RegExp) => {
      const out: Record<string, number> = {};
      if (!v || typeof v !== "object") return out;
      for (const [k, t] of Object.entries(v as Record<string, unknown>).slice(0, 2000)) {
        if (k.length <= 300 && re.test(k) && typeof t === "number" && Number.isFinite(t) && t > 0) out[k] = Math.floor(t);
      }
      return out;
    };
    store.mergeChatSeen(clean(b.agents, AGENT_RE), clean(b.sessions, /^[a-z0-9_-]{1,32}:.+$/));
    return c.json({ ok: true });
  });
  // 長押しメニュー: ピン留め・削除（アプリの一覧から外すだけ。Hermes の記録は消さない）
  app.post("/api/sessions/:agent/:id/mark", async (c) => {
    const agent = c.req.param("agent");
    if (!sessions || !AGENT_RE.test(agent)) return c.json(fail("知らないエージェント"), 404);
    const b = await c.req.json<{ pinned?: unknown; hidden?: unknown; title?: unknown; rename?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const flag = (v: unknown) => (typeof v === "boolean" ? v : undefined);
    const m = {
      pinned: flag(b.pinned),
      hidden: flag(b.hidden),
      title: typeof b.title === "string" ? b.title : undefined,
      rename: typeof b.rename === "string" || b.rename === null ? (b.rename as string | null) : undefined,
    };
    if (m.pinned === undefined && m.hidden === undefined && m.rename === undefined) return c.json(fail("pinned・hidden・rename のどれかが要る"), 400);
    store.markSession(agent, c.req.param("id").slice(0, 200), m);
    return c.json({ ok: true });
  });
  app.get("/api/sessions/:agent/:id", async (c) => {
    if (!sessions || !AGENT_RE.test(c.req.param("agent"))) return c.json(fail("知らないエージェント"), 404);
    try {
      return c.json({ ok: true, view: await sessions.view(c.req.param("agent"), c.req.param("id")) });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  });
  app.get("/api/sessions/:agent/:id/older", async (c) => {
    if (!sessions || !AGENT_RE.test(c.req.param("agent"))) return c.json(fail("知らないエージェント"), 404);
    const before = c.req.query("before") ?? "";
    if (!before || before.length > 100) return c.json(fail("before が要る"), 400);
    try {
      const page = await sessions.older(c.req.param("agent"), c.req.param("id"), before, Math.max(0, Number(c.req.query("offset") ?? 0) || 0));
      return c.json({ ok: true, ...page });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  });
  app.get("/api/sessions/:agent/:id/last", async (c) => {
    if (!sessions || !AGENT_RE.test(c.req.param("agent"))) return c.json(fail("知らないエージェント"), 404);
    try {
      return c.json({ ok: true, text: await sessions.lastLine(c.req.param("agent"), c.req.param("id")) });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  });
  app.post("/api/sessions/:agent/send", async (c) => {
    if (!sessions || !AGENT_RE.test(c.req.param("agent"))) return c.json(fail("知らないエージェント"), 404);
    try {
      let id: string | null = null;
      let text = "";
      let files: ShareFile[] = [];
      if ((c.req.header("content-type") ?? "").startsWith("multipart/form-data")) {
        // 添付つき（写真・PDF など）
        const form = await c.req.formData();
        const parsed = await readForm(form);
        files = parsed.files;
        text = parsed.meta.text;
        id = typeof form.get("id") === "string" && form.get("id") ? String(form.get("id")) : null;
        checkFiles(files);
      } else {
        const body = await c.req.json<{ id?: string | null; text?: string }>().catch(() => ({}) as { id?: string | null; text?: string });
        id = body.id ?? null;
        text = body.text ?? "";
      }
      const sid = await sessions.send(c.req.param("agent"), id, text, files);
      // 送った直後は、新しいセッション・動き出した状態が一覧にすぐ出るよう、使い回しを捨てる
      lists.forget(c.req.param("agent"));
      return c.json({ ok: true, id: sid });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  });
  app.post("/api/sessions/:agent/:id/stop", async (c) => {
    if (!sessions) return c.json(fail("セッションは使えない"), 404);
    try {
      await sessions.stop(c.req.param("agent"), c.req.param("id"));
      lists.forget(c.req.param("agent"));
      return c.json({ ok: true });
    } catch (e) {
      return c.json(fail(e), 500);
    }
  });
}
