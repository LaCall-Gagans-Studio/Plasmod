import { describe, expect, test } from "bun:test";
import { config } from "../src/server/config";
import { createApp } from "../src/server/app";
import { Store } from "../src/server/store";
import { amivoice, amivoiceText, recognizeSpeech, speechEngines } from "../src/server/speech";
import { encodeWav, remoteDictation, Segmenter } from "../src/web/recorder-dictation";

const cfgWith = (o: Partial<typeof config> = {}) => ({ ...config, amivoiceKey: "", ...o });
const RATE = 16000;
const tone = (sec: number, amp: number) => Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => amp * Math.sin(i / 5));
const frames = (a: Float32Array, n = 1600) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));

describe("AmiVoice の中継（サーバー）", () => {
  test("キーが無いと使えない一覧になり、認識は 503", async () => {
    expect(speechEngines(cfgWith())).toEqual([{ id: "amivoice", label: "AmiVoice", available: false }]);
    expect(speechEngines(cfgWith({ amivoiceKey: "k" }))[0].available).toBe(true);
    await expect(recognizeSpeech("amivoice", new Uint8Array(10), cfgWith())).rejects.toMatchObject({ status: 503 });
    await expect(recognizeSpeech("nope", new Uint8Array(10), cfgWith())).rejects.toMatchObject({ status: 400 });
    await expect(recognizeSpeech("amivoice", new Uint8Array(0), cfgWith({ amivoiceKey: "k" }))).rejects.toMatchObject({ status: 400 });
  });

  test("ログ無しの口に、キー・エンジン名・音声（最後のパート）を送り、text を返す", async () => {
    let url = "";
    let form: FormData | null = null;
    const f = (async (u: string, init: RequestInit) => {
      url = u;
      form = init.body as FormData;
      return new Response(JSON.stringify({ text: " こんにちは ", code: "", message: "" }));
    }) as unknown as typeof fetch;
    const text = await amivoice.recognize(new Uint8Array([1, 2, 3]), cfgWith({ amivoiceKey: "K", amivoiceEngine: "-a-general" }), f);
    expect(text).toBe("こんにちは");
    expect(url).toBe("https://acp-api.amivoice.com/v1/nolog/recognize");
    expect([...form!.keys()]).toEqual(["u", "d", "a"]);
    expect(form!.get("u")).toBe("K");
    expect(form!.get("d")).toBe("grammarFileNames=-a-general");
    await amivoice.recognize(new Uint8Array([1]), cfgWith({ amivoiceKey: "K", amivoiceLog: true }), f);
    expect(url).toBe("https://acp-api.amivoice.com/v1/recognize");
  });

  test("エラーの code は失敗、話し声なし（o）は空文字", () => {
    expect(amivoiceText({ code: "o", message: "x", text: "" })).toBe("");
    expect(() => amivoiceText({ code: "-", message: "illegal" })).toThrow("キーが正しくない");
    expect(() => amivoiceText({ code: "b", message: "busy" })).toThrow("混み合っている");
  });

  test("画面の口: 一覧にキーは出ない。キー無しの認識は 503", async () => {
    const app = createApp({ ...cfgWith({ amivoiceKey: "SECRET" }), devNoAuth: true }, {} as never, new Store(":memory:"), ".", {});
    const list = await app.request("/api/speech/engines");
    expect(await list.text()).not.toContain("SECRET");
    const off = createApp({ ...cfgWith(), devNoAuth: true }, {} as never, new Store(":memory:"), ".", {});
    const r = await off.request("/api/speech/recognize?engine=amivoice", { method: "POST", body: new Uint8Array([1, 2]) });
    expect(r.status).toBe(503);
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
    const d = remoteDictation("amivoice", { onFinal: () => {}, onError: (m) => got.push(m) }, async () => "");
    d.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toEqual(["マイクが許可されていない"]);
  });
});
