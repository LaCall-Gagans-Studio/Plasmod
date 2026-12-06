import { describe, expect, test } from "bun:test";
import { config } from "../src/server/config";
import { createApp } from "../src/server/app";
import { Store } from "../src/server/store";
import { aqua, aquaText, typeless, typelessText, type KeyStore, recognizeSpeech, removeKey, saveKey, speechEngines, testKey, validKey, withStoredKeys } from "../src/server/speech";
import { encodeWav, remoteDictation, Segmenter } from "../src/web/recorder-dictation";

const cfgWith = (o: Partial<typeof config> = {}) => ({ ...config, aquaKey: "", typelessKey: "", ...o });
const RATE = 16000;
const tone = (sec: number, amp: number) => Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => amp * Math.sin(i / 5));
const frames = (a: Float32Array, n = 1600) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

describe("音声認識の中継（サーバー）", () => {
  test("キーが無いと使えない一覧になり、認識は 503", async () => {
    expect(speechEngines(cfgWith())).toEqual(["aqua", "typeless"].map((id, i) => ({ id, label: ["Aqua Voice", "Typeless"][i], available: false, source: "none", tail: "" })));
    expect(speechEngines(cfgWith({ aquaKey: "k" }))[0].available).toBe(true);
    await expect(recognizeSpeech("aqua", new Uint8Array(10), cfgWith())).rejects.toMatchObject({ status: 503 });
    await expect(recognizeSpeech("nope", new Uint8Array(10), cfgWith())).rejects.toMatchObject({ status: 400 });
    await expect(recognizeSpeech("amivoice", new Uint8Array(10), cfgWith())).rejects.toMatchObject({ status: 400 });
    await expect(recognizeSpeech("aqua", new Uint8Array(0), cfgWith({ aquaKey: "k" }))).rejects.toMatchObject({ status: 400 });
  });

  test("画面の口: 一覧にキーは出ない。キー無しの認識は 503", async () => {
    const app = createApp({ ...cfgWith({ aquaKey: "SECRET" }), devNoAuth: true }, {} as never, new Store(":memory:"), ".", {});
    const list = await app.request("/api/speech/engines");
    expect(await list.text()).not.toContain("SECRET");
    const off = createApp({ ...cfgWith(), devNoAuth: true }, {} as never, new Store(":memory:"), ".", {});
    const r = await off.request("/api/speech/recognize?engine=aqua", { method: "POST", body: new Uint8Array([1, 2]) });
    expect(r.status).toBe(503);
  });

  test("取り除いたエンジンが端末に残っていたら、端末標準に戻す", async () => {
    const mem = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
    const { speechEngine, DEVICE_ENGINE } = await import("../src/web/speech-engine");
    mem.set("gh-speech-engine", "amivoice");
    expect(speechEngine()).toBe(DEVICE_ENGINE);
    expect(mem.has("gh-speech-engine")).toBe(false);
    mem.set("gh-speech-engine", "aqua");
    expect(speechEngine()).toBe("aqua");
  });
});

describe("録音の WAV と声の区切り（端末側）", () => {
  test("48kHz を 16kHz・16bit・モノの WAV にする", () => {
    const wav = encodeWav(Float32Array.from({ length: 24000 }, (_, i) => 0.5 * Math.sin(i / 5)), 48000);
    const v = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe("WAVE");
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(8000 * 2);
    expect(wav.length).toBe(44 + 16000);
  });

  test("声のあと静かになったら 1 区切りになる。手前の少しも含む", () => {
    const seg = new Segmenter(RATE);
    const out: Float32Array[] = [];
    for (const f of frames(tone(0.5, 0))) out.push(...seg.push(f));
    for (const f of frames(tone(1, 0.3))) out.push(...seg.push(f));
    expect(out.length).toBe(0);
    for (const f of frames(tone(1.2, 0))) out.push(...seg.push(f));
    expect(out.length).toBe(1);
    expect(out[0].length / RATE).toBeGreaterThan(1.3);
    expect(out[0].length / RATE).toBeLessThan(2.4);
  });

  test("短い雑音は捨てる。止めたとき、話の途中は返す。長すぎる声は区切る", () => {
    const noise = new Segmenter(RATE);
    for (const f of [...frames(tone(0.1, 0.3)), ...frames(tone(1.2, 0))]) expect(noise.push(f)).toEqual([]);
    expect(noise.flush()).toBeNull();
    const mid = new Segmenter(RATE);
    for (const f of frames(tone(1, 0.3))) mid.push(f);
    expect(mid.flush()!.length / RATE).toBeGreaterThanOrEqual(1);
    const long = new Segmenter(RATE, { threshold: 0.015, silenceSec: 0.8, prerollSec: 0.3, maxSec: 2, minSpeechSec: 0.25 });
    const out: Float32Array[] = [];
    for (const f of frames(tone(5, 0.3))) out.push(...long.push(f));
    expect(out.length).toBe(2);
  });
});

describe("サーバー経由の音声入力の流れ", () => {
  test("マイクが使えないときは許可のエラーを返し、止まる", async () => {
    const got: string[] = [];
    (globalThis as { navigator?: unknown }).navigator = { mediaDevices: { getUserMedia: async () => Promise.reject(Object.assign(new Error("x"), { name: "NotAllowedError" })) } };
    const d = remoteDictation("aqua", { onFinal: () => {}, onError: (m) => got.push(m) }, async () => "");
    d.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toEqual(["マイクが許可されていない"]);
  });
});

describe("画面から入れるキー", () => {
  const mem = (): KeyStore & { m: Map<string, string> } => {
    const m = new Map<string, string>();
    return { m, get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), delete: (k) => void m.delete(k) };
  };
  test("形の確認。空・短い・空白入りは受けない", () => {
    expect(validKey("  abcdefgh12345678  ")).toBe("abcdefgh12345678");
    for (const bad of ["", "short", "with space inside", "日本語のキーですよ12345", 5, null]) expect(() => validKey(bad)).toThrow();
  });
  test("保存したキーは環境変数より優先。一覧には末尾 4 文字だけ。消すと環境変数に戻る", () => {
    const s = mem();
    const env = cfgWith({ aquaKey: "ENVKEY-0000-ZZZZ" });
    saveKey("aqua", "APPKEY-1111-WXYZ", s);
    expect(withStoredKeys(env, s).aquaKey).toBe("APPKEY-1111-WXYZ");
    const [e] = speechEngines(env, s);
    expect(e).toMatchObject({ available: true, source: "app", tail: "WXYZ" });
    expect(JSON.stringify(speechEngines(env, s))).not.toContain("APPKEY");
    removeKey("aqua", s);
    expect(withStoredKeys(env, s).aquaKey).toBe("ENVKEY-0000-ZZZZ");
    expect(speechEngines(env, s)[0]).toMatchObject({ source: "env", tail: "" });
    expect(() => saveKey("nope", "abcdefgh1234", s)).toThrow();
  });
  test("口: 入れる・一覧・消す。返事のどこにもキーは出ない。キーの形が悪いと 400", async () => {
    const app = createApp({ ...cfgWith(), devNoAuth: true }, {} as never, new Store(":memory:"), ".", {}); // plasmod-rootd 無し + 認証なしの開発 = 確認なし
    const put = (key: string) => app.request("/api/speech/engines/aqua/key", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    expect((await put("bad")).status).toBe(400);
    const r = await put("SECRETKEY-123456789");
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toContain("SECRETKEY");
    expect(JSON.parse(text).engines[0]).toMatchObject({ available: true, source: "app", tail: "6789" });
    expect(await (await app.request("/api/speech/engines")).text()).not.toContain("SECRETKEY");
    const del = await app.request("/api/speech/engines/aqua/key", { method: "DELETE" });
    expect(JSON.parse(await del.text()).engines[0]).toMatchObject({ available: false, source: "none" });
  });
});

describe("キーの保存・削除の本人確認", () => {
  const { mkdtempSync, rmSync } = require("node:fs") as typeof import("node:fs");
  const { createServer } = require("node:net") as typeof import("node:net");
  const { join } = require("node:path") as typeof import("node:path");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const { RootClient } = require("../src/server/root") as typeof import("../src/server/root");
  const { tailscaleEnv } = require("../src/server/auth") as typeof import("../src/server/auth");
  const EMAIL = "owner@example.com";
  const ME = { "Tailscale-User-Login": EMAIL, "X-Forwarded-For": "100.64.0.9" };

  async function setup(reply: (r: Record<string, unknown>) => Record<string, unknown>) {
    const dir = mkdtempSync(join(tmpdir(), "speech-rootd-"));
    const sock = join(dir, "app.sock");
    const seen: Record<string, unknown>[] = [];
    const srv = createServer((c) => {
      let buf = "";
      c.on("data", (d) => {
        buf += d.toString();
        if (!buf.includes("\n")) return;
        const req = JSON.parse(buf.split("\n")[0]);
        seen.push(req);
        c.end(JSON.stringify(reply(req)) + "\n");
      });
    }).listen(sock);
    const cfg = { ...cfgWith(), allowedLogins: [EMAIL], devNoAuth: false, tailscaleSelfIps: ["100.64.0.1"] };
    const raw = createApp(cfg, {} as never, new Store(":memory:"), ".", { rootd: new RootClient(sock, 2000) });
    const call = (method: string, body: unknown, headers: Record<string, string> = ME) =>
      raw.request("/api/speech/engines/aqua/key", { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }, tailscaleEnv());
    return { call, seen, done: () => { srv.close(); rmSync(dir, { recursive: true, force: true }); } };
  }

  test("本人確認が無い・違うと保存も削除もできない。通ると保存できる。パスワードは返事に出ない", async () => {
    const t = await setup((r) => (r.password === "PW-OK" ? { ok: true } : { ok: false, code: "bad_password", error: "パスワードが違う" }));
    try {
      expect((await t.call("PUT", { key: "KEYKEYKEY-123456" })).status).toBe(400);
      expect((await t.call("PUT", { key: "KEYKEYKEY-123456", password: "nope" })).status).toBe(403);
      expect(t.seen.length).toBe(1);
      const ok = await t.call("PUT", { key: "KEYKEYKEY-123456", password: "PW-OK" });
      expect(ok.status).toBe(200);
      const text = await ok.text();
      expect(text).not.toContain("PW-OK");
      expect(text).not.toContain("KEYKEYKEY");
      expect(t.seen[1]).toMatchObject({ op: "verify_owner", purpose: "speech-key", password: "PW-OK" });
      expect(t.seen[1]).not.toHaveProperty("key");
      expect((await t.call("DELETE", {})).status).toBe(400);
      expect((await t.call("DELETE", { password: "nope" })).status).toBe(403);
      expect(JSON.parse(await (await t.call("DELETE", { password: "PW-OK" })).text()).engines[0].source).toBe("none");
    } finally {
      t.done();
    }
  });

  test("本人でない・Tailscale の外からは、確認の前に断る", async () => {
    const t = await setup(() => ({ ok: true }));
    try {
      expect((await t.call("PUT", { key: "KEYKEYKEY-123456", password: "PW-OK" }, {})).status).toBe(403);
      expect((await t.call("PUT", { key: "KEYKEYKEY-123456", password: "PW-OK" }, { ...ME, "Tailscale-User-Login": "other@example.com" })).status).toBe(403);
      expect(t.seen).toEqual([]);
    } finally {
      t.done();
    }
  });

  test("plasmod-rootd が無く、認証なしでもない環境では変えられない", async () => {
    const app = createApp({ ...cfgWith(), allowedLogins: [EMAIL], devNoAuth: false, tailscaleSelfIps: [] }, {} as never, new Store(":memory:"), ".", {});
    const r = await app.request("/api/speech/engines/aqua/key", { method: "PUT", headers: { "Content-Type": "application/json", ...ME }, body: JSON.stringify({ key: "KEYKEYKEY-123456", password: "x" }) }, tailscaleEnv());
    expect([403, 404]).toContain(r.status);
  });
});

describe("Aqua Voice / Typeless", () => {
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
  test("Aqua: dictations に Bearer・WAV・言語を送り、text を返す。キーは本文に載せない", async () => {
    let url = "", init: RequestInit | undefined;
    const f = (async (u: string, i: RequestInit) => ((url = u), (init = i), json({ text: " こんにちは。 " }))) as unknown as typeof fetch;
    expect(await aqua.recognize(new Uint8Array([1, 2]), cfgWith({ aquaKey: "AQ-KEY", speechLang: "ja" }), f)).toBe("こんにちは。");
    expect(url).toBe("https://api.aquavoice.com/v1/dictations");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer AQ-KEY");
    const form = init?.body as FormData;
    expect(form.get("operation")).toBe("dictate");
    expect(form.get("language")).toBe("ja");
    expect(form.get("audio")).toBeInstanceOf(Blob);
    expect([...form.keys()]).not.toContain("key");
    await aqua.recognize(new Uint8Array([1]), cfgWith({ aquaKey: "AQ-KEY", speechLang: "auto" }), f);
    expect((init?.body as FormData).has("language")).toBe(false);
  });
  test("Aqua: 失敗の読み分け。接続テストは /me（音声を送らない）", async () => {
    expect(() => aquaText(401, null)).toThrow("キーが正しくない");
    expect(() => aquaText(402, null)).toThrow("billing");
    expect(() => aquaText(503, null)).toThrow("HTTP 503");
    expect(aquaText(200, {})).toBe("");
    const urls: string[] = [];
    const ok = (async (u: string) => (urls.push(u), json({ id: "usr_1" }))) as unknown as typeof fetch;
    await testKey("aqua", cfgWith({ aquaKey: "AQ-KEY" }), ok);
    expect(urls).toEqual(["https://api.aquavoice.com/v1/me"]);
    await expect(testKey("aqua", cfgWith({ aquaKey: "AQ-KEY" }), (async () => json({}, 401)) as unknown as typeof fetch)).rejects.toMatchObject({ status: 401 });
  });
  test("Typeless: Token・model・WAV を送り、result.transcript を返す", async () => {
    let url = "", init: RequestInit | undefined;
    const f = (async (u: string, i: RequestInit) => ((url = u), (init = i), json({ status: "success", result: { transcript: "明日の会議は十時です。" } }))) as unknown as typeof fetch;
    expect(await typeless.recognize(new Uint8Array([1, 2]), cfgWith({ typelessKey: "tls_sk_X", typelessModel: "typeless-1.0-lite" }), f)).toBe("明日の会議は十時です。");
    expect(url).toBe("https://api.typelessapi.com/v1/transcribe");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Token tls_sk_X");
    const form = init?.body as FormData;
    expect(form.get("model")).toBe("typeless-1.0-lite");
    expect(form.get("language")).toBe("ja");
    expect(form.get("audio")).toBeInstanceOf(Blob);
  });
  test("Typeless: エラーの code を読み分ける。接続テストは無音を 1 回送る", async () => {
    expect(() => typelessText(401, { error: { code: "INVALID_API_KEY" } })).toThrow("キーが正しくない");
    expect(() => typelessText(402, { error: { code: "INSUFFICIENT_BALANCE" } })).toThrow("残高");
    expect(() => typelessText(403, { error: { code: "ACCOUNT_SUSPENDED" } })).toThrow("止まっている");
    expect(() => typelessText(500, null)).toThrow("HTTP 500");
    let n = 0;
    const ok = (async () => (n++, json({ status: "success", result: { transcript: "" } }))) as unknown as typeof fetch;
    await testKey("typeless", cfgWith({ typelessKey: "tls_sk_X" }), ok);
    expect(n).toBe(1);
    await expect(testKey("typeless", cfgWith({ typelessKey: "tls_sk_X" }), (async () => json({ status: "error", error: { code: "INVALID_API_KEY" } }, 401)) as unknown as typeof fetch)).rejects.toMatchObject({ status: 401 });
  });
  test("画面から入れたキーは、エンジンごとに別々に保存される", () => {
    const m = new Map<string, string>();
    const s: KeyStore = { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), delete: (k) => void m.delete(k) };
    saveKey("aqua", "AQUAKEY-111111", s);
    saveKey("typeless", "tls_sk_222222", s);
    const eff = withStoredKeys(cfgWith(), s);
    expect([eff.aquaKey, eff.typelessKey]).toEqual(["AQUAKEY-111111", "tls_sk_222222"]);
    const list = speechEngines(cfgWith(), s);
    expect(list.map((e) => [e.id, e.available, e.tail])).toEqual([["aqua", true, "1111"], ["typeless", true, "2222"]]);
    expect(JSON.stringify(list)).not.toContain("AQUAKEY");
    removeKey("aqua", s);
    expect(speechEngines(cfgWith(), s)[0].available).toBe(false);
  });
});
