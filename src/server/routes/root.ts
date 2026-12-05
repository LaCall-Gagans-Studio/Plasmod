// root 作業の承認（plasmod-rootd）
import { type Context } from "hono";
import { requireRootLogin } from "../auth";
import { AllowlistError, cleanLogins, cleanModels, loginsScript, modelsScript } from "../allowlists";
import { validRootId } from "../root";
import { applyHeldCommand } from "../deploy-held";
import type { RouteContext } from "./context";

export function rootRoutes({ app, cfg, store, rootd, system, deployHeld }: RouteContext) {
  // ---- root 作業の承認（plasmod-rootd）----
  // Tailscale の入口から来た VPS の外の本人が必須。パスワードは plasmod-rootd（root）が照合する。ここでは保存もログもしない。
  app.use("/api/root/*", requireRootLogin(cfg));
  app.use("/api/root/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    return next();
  });
  const rootFail = (c: Context, e: unknown) => c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  const rootStatus = (r: { code?: string }) =>
    r.code === "locked"
      ? 429
      : ["bad_password", "no_password", "bad_passkey", "use_passkey", "use_password", "forbidden"].includes(r.code ?? "")
        ? 403
        : r.code === "not_found"
          ? 404
          : 409;
  // 本人確認: パスワードか指紋の返事（どちらを使うかは plasmod-rootd が決める）。中身はここでは見ない・残さない
  const ownerAuth = (body: Record<string, unknown>) => {
    const password = typeof body.password === "string" && body.password ? body.password : undefined;
    const passkey = body.passkey && typeof body.passkey === "object" && !Array.isArray(body.passkey) ? body.passkey : undefined;
    return password || passkey ? { password, passkey } : null;
  };
  const by = (c: Context) => String(c.get("loginName" as never) ?? "");
  app.get("/api/root/requests", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    try {
      return c.json(await rootd.call({ op: "list" }));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  app.get("/api/root/requests/:id", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    if (!validRootId(c.req.param("id"))) return c.json({ ok: false, error: "ID が不正" }, 400);
    try {
      const r = await rootd.call({ op: "get", id: c.req.param("id") });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  app.post("/api/root/requests/:id/approve", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    if (!validRootId(c.req.param("id"))) return c.json({ ok: false, error: "ID が不正" }, 400);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body);
    if (typeof body.digest !== "string" || !auth) return c.json({ ok: false, error: "digest と本人確認が要る" }, 400);
    try {
      const r = await rootd.call({ op: "approve", id: c.req.param("id"), digest: body.digest, ...auth, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  // 部品の依頼を「元に戻す」: plasmod-rootd が戻す依頼を作り、同じパスワードで承認する（照合は root 側）
  app.post("/api/root/requests/:id/undo", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    if (!validRootId(c.req.param("id"))) return c.json({ ok: false, error: "ID が不正" }, 400);
    const auth = ownerAuth(await c.req.json<Record<string, unknown>>().catch(() => ({})));
    if (!auth) return c.json({ ok: false, error: "本人確認が要る" }, 400);
    try {
      const r = await rootd.call({ op: "undo", id: c.req.param("id"), ...auth, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  // オーナーが打ったコマンド: 依頼を作って、同じパスワードで承認する（照合は plasmod-rootd）。本文はログに出さない
  // Nous のログイン・MCP の有効無効（設定の「接続」）。どちらも毎回パスワード。MCP のログインはダッシュボードで行う
  app.post("/api/root/connections/:action", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    const action = c.req.param("action");
    if (action !== "reconnect" && action !== "toggle") return c.json({ ok: false, error: "知らない操作" }, 404);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body);
    if (!auth) return c.json({ ok: false, error: "本人確認が要る" }, 400);
    try {
      const r =
        action === "reconnect"
          ? await rootd.call({ op: "nous_login", ...auth, by: by(c) })
          : await rootd.call({ op: "mcp_toggle", profile: body.profile, name: body.name, enable: body.enable, ...auth, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  // 許可リストを見る。ログインは今動いているアプリの設定、モデルは仲介が読んだ /etc/plasmod-models.json
  app.get("/api/root/allowlists", async (c) => {
    const m = system ? await system.modelAllowlist() : { models: {}, current: {}, error: "システムは使えない" };
    return c.json({ logins: cfg.allowedLogins, me: cfg.devNoAuth ? "" : String(c.get("loginName" as never) ?? "").replace(/（Tailscale）$/, ""), rootd: !!rootd, ...m });
  });
  // 許可リスト（ログイン・モデル）の書き換え。決まった形のスクリプトにして、持ち主のパスワードで実行する
  app.post("/api/root/allowlist/:kind", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body);
    if (!auth) return c.json({ ok: false, error: "本人確認が要る" }, 400);
    let command: string;
    try {
      if (c.req.param("kind") === "logins") command = loginsScript(cleanLogins(body.logins, cfg.devNoAuth ? "" : by(c).replace(/（Tailscale）$/, "")));
      else if (c.req.param("kind") === "models") command = modelsScript(cleanModels(body.models));
      else return c.json({ ok: false, error: "知らない種類" }, 404);
    } catch (e) {
      if (e instanceof AllowlistError) return c.json({ ok: false, error: e.message }, 400);
      throw e;
    }
    try {
      const r = await rootd.call({ op: "run", command, ...auth, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  app.post("/api/root/run", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body);
    if (typeof body.command !== "string" || !body.command.trim()) return c.json({ ok: false, error: "コマンドが要る" }, 400);
    if (!auth) return c.json({ ok: false, error: "本人確認が要る" }, 400);
    try {
      const r = await rootd.call({ op: "run", command: body.command, ...auth, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  // 自動デプロイが root の手作業待ちで止めている変更。あれば画面の上に帯を出し、パスワードでその場で反映する
  app.get("/api/root/deploy-held", async (c) => {
    if (!rootd || !deployHeld) return c.json({ ok: true, held: null });
    try {
      return c.json({ ok: true, held: await deployHeld() });
    } catch (e) {
      return rootFail(c, e);
    }
  });
  app.post("/api/root/deploy-held", async (c) => {
    if (!rootd || !deployHeld) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body);
    if (!auth) return c.json({ ok: false, error: "本人確認が要る" }, 400);
    try {
      const held = await deployHeld();
      if (!held) return c.json({ ok: false, error: "反映待ちの変更は無い" }, 409);
      // 画面で見た内容と今の main が違えば入れない（見ていない変更まで入れない）
      if (typeof body.commit === "string" && body.commit !== held.commit) return c.json({ ok: false, code: "changed", error: "main が進んだ。内容を見直してから入れる", held }, 409);
      const r = await rootd.call({ op: "run", command: applyHeldCommand(held), ...auth, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  // ---- 本人確認の設定（設定の「セキュリティ」）----
  // パスワードの変更・方式の切り替え・指紋の登録と削除。plasmod-rootd は依頼（表）にしないので、表にもエージェントにも出ない。
  // 新しいパスワードも指紋の返事も、ここでは保存もログもしない
  app.get("/api/root/security", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    try {
      const r = await rootd.call({ op: "security" });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  app.post("/api/root/security/:action", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    const action = c.req.param("action");
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body) ?? {};
    let req: Record<string, unknown>;
    if (action === "challenge") req = { op: "auth_challenge" };
    else if (action === "password") req = { op: "password_change", new_password: body.new_password, ...auth };
    else if (action === "passkey") req = { op: "passkey_register", register: body.register, ...auth };
    else if (action === "passkey-delete") req = { op: "passkey_delete", key_id: body.key_id, ...auth };
    else if (action === "method") req = { op: "auth_method", method: body.method, ...auth };
    else return c.json({ ok: false, error: "知らない操作" }, 404);
    try {
      const r = await rootd.call({ ...req, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  app.post("/api/root/requests/:id/reject", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd は使えない" }, 404);
    if (!validRootId(c.req.param("id"))) return c.json({ ok: false, error: "ID が不正" }, 400);
    try {
      const r = await rootd.call({ op: "reject", id: c.req.param("id"), by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
}
