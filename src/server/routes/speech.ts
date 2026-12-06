// 音声入力: 使える音声認識の一覧、キーの登録・削除・確認、録った音声を文字にする口
import { type Context } from "hono";
import { requireRootLogin } from "../auth";
import { ownerAuth, rootStatus } from "../root";
import type { RouteContext } from "./context";
import { AppSettings } from "../profiles";
import { type KeyStore, recognizeSpeech, removeKey, saveKey, SpeechError, speechEngines, testKey, withStoredKeys } from "../speech";

export function speechRoutes({ app, cfg, store, rootd }: RouteContext) {
  const keys = (): KeyStore => {
    const s = new AppSettings(store.db);
    return { get: (k) => s.get(k), set: (k, v) => s.set(k, v), delete: (k) => void store.db.query("DELETE FROM app_settings WHERE key = ?").run(k) };
  };
  const fail = (c: Context, e: unknown) => {
    if (e instanceof SpeechError) return c.json({ ok: false, error: e.message }, e.status as 400);
    return c.json({ ok: false, error: "音声認識に失敗した" }, 500);
  };
  // キーの保存・削除は、Tailscale の入口から来た本人が、パスワードか生体認証を通したときだけ（plasmod-rootd が照合）。
  // 認証なしの開発（devNoAuth）のときだけ確認なしで通す。本番で plasmod-rootd が無ければ変えられない
  const proof = !cfg.devNoAuth;
  const owner = async (c: Context): Promise<Response | null> => {
    if (cfg.devNoAuth) return null;
    if (!rootd) return c.json({ ok: false, error: "plasmod-rootd が無いので、キーは変えられない" }, 404);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body);
    if (!auth) return c.json({ ok: false, error: "本人確認が要る" }, 400);
    try {
      const r = await rootd.call({ op: "verify_owner", purpose: "speech-key", ...auth, by: String(c.get("loginName" as never) ?? "") });
      return r.ok ? null : c.json(r, rootStatus(r) as 403);
    } catch {
      return c.json({ ok: false, error: "plasmod-rootd につながらない" }, 500);
    }
  };
  app.use("/api/speech/engines/:id/key", requireRootLogin(cfg));
  app.get("/api/speech/engines", (c) => c.json(speechEngines(cfg, keys()).map((e) => ({ ...e, proof }))));
  // キーは書き込み専用。返事にもログにも出さない
  app.put("/api/speech/engines/:id/key", async (c) => {
    try {
      const body = await c.req.json<{ key?: unknown }>().catch(() => ({}) as { key?: unknown });
      const refused = await owner(c);
      if (refused) return refused;
      saveKey(c.req.param("id"), body.key, keys());
      return c.json({ ok: true, engines: speechEngines(cfg, keys()).map((e) => ({ ...e, proof })) });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.delete("/api/speech/engines/:id/key", async (c) => {
    try {
      const refused = await owner(c);
      if (refused) return refused;
      removeKey(c.req.param("id"), keys());
      return c.json({ ok: true, engines: speechEngines(cfg, keys()).map((e) => ({ ...e, proof })) });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.post("/api/speech/engines/:id/test", async (c) => {
    try {
      await testKey(c.req.param("id"), withStoredKeys(cfg, keys()));
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.post("/api/speech/recognize", async (c) => {
    try {
      const text = await recognizeSpeech(c.req.query("engine") ?? "", new Uint8Array(await c.req.arrayBuffer()), withStoredKeys(cfg, keys()));
      return c.json({ ok: true, text });
    } catch (e) {
      return fail(c, e);
    }
  });
}
