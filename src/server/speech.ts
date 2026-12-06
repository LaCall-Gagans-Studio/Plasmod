// 音声入力のサーバー側。ブラウザが録った音声（WAV）を受け取り、外の音声認識 API に中継して文字にする。
// API のキーはここ（環境変数）にだけある。新しい API は SpeechAdapter を 1 つ足して ADAPTERS に並べるだけ。
import type { Config } from "./config";

export class SpeechError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

type KeyField = "amivoiceKey" | "aquaKey" | "typelessKey";

export interface SpeechAdapter {
  id: string;
  label: string;
  /** Config のどの項目にキーが入るか（画面から入れたキーもここに重ねる） */
  keyField: KeyField;
  /** キーが通るかを確かめる軽い呼び出し。無ければ無音の音声を 1 回送る */
  check?(cfg: Config, f?: typeof fetch): Promise<void>;
  configured(cfg: Config): boolean;
  /** 16bit PCM の WAV を文字にする。話し声が無ければ空文字 */
  recognize(wav: Uint8Array, cfg: Config, f?: typeof fetch): Promise<string>;
}

const AMIVOICE_URL = "https://acp-api.amivoice.com/v1/recognize";
const AMIVOICE_URL_NOLOG = "https://acp-api.amivoice.com/v1/nolog/recognize";

/** code と message が入っているとき失敗。o は「話し声が見つからなかった」なので失敗にしない */
export function amivoiceText(body: { text?: string; code?: string; message?: string }): string {
  if (body.code && body.code !== "o") {
    const hint = body.code === "-" ? "キーが正しくない" : body.code === "b" ? "混み合っている" : (body.message ?? "");
    throw new SpeechError(`AmiVoice: ${hint || body.code}`, body.code === "-" ? 401 : 502);
  }
  return (body.text ?? "").trim();
}

export const amivoice: SpeechAdapter = {
  id: "amivoice",
  label: "AmiVoice",
  keyField: "amivoiceKey",
  configured: (cfg) => !!cfg.amivoiceKey,
  async recognize(wav, cfg, f = fetch) {
    const form = new FormData();
    form.set("u", cfg.amivoiceKey);
    form.set("d", `grammarFileNames=${cfg.amivoiceEngine || "-a-general"}`);
    form.set("a", new Blob([wav as Uint8Array<ArrayBuffer>], { type: "audio/wav" }), "audio.wav"); // 音声は最後のパート
    const res = await f(cfg.amivoiceLog ? AMIVOICE_URL : AMIVOICE_URL_NOLOG, { method: "POST", body: form, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new SpeechError(`AmiVoice に届かない（HTTP ${res.status}）`);
    return amivoiceText((await res.json()) as { text?: string; code?: string; message?: string });
  },
};

const AQUA_URL = "https://api.aquavoice.com/v1";
const wavBlob = (wav: Uint8Array) => new Blob([wav as Uint8Array<ArrayBuffer>], { type: "audio/wav" });
const lang = (cfg: Config) => (cfg.speechLang && cfg.speechLang !== "auto" ? cfg.speechLang : "");

/** Aqua Voice の dictations: 辞書・置換・整形が効いた「仕上がった文章」が返る。1 人の話者・10 分まで */
export const aqua: SpeechAdapter = {
  id: "aqua",
  label: "Aqua Voice",
  keyField: "aquaKey",
  configured: (cfg) => !!cfg.aquaKey,
  async check(cfg, f = fetch) {
    const res = await f(`${AQUA_URL}/me`, { headers: { Authorization: `Bearer ${cfg.aquaKey}` }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 401 || res.status === 403) throw new SpeechError("Aqua Voice: キーが正しくない", 401);
    if (!res.ok) throw new SpeechError(`Aqua Voice に届かない（HTTP ${res.status}）`);
  },
  async recognize(wav, cfg, f = fetch) {
    const form = new FormData();
    form.set("operation", "dictate");
    if (lang(cfg)) form.set("language", lang(cfg));
    form.set("audio", wavBlob(wav), "audio.wav");
    const res = await f(`${AQUA_URL}/dictations`, { method: "POST", headers: { Authorization: `Bearer ${cfg.aquaKey}` }, body: form, signal: AbortSignal.timeout(30_000) });
    return aquaText(res.status, await res.json().catch(() => null));
  },
};

export function aquaText(status: number, body: { text?: string; error?: { code?: string; message?: string } } | null): string {
  if (status === 401 || status === 403) throw new SpeechError("Aqua Voice: キーが正しくない（権限が足りない）", 401);
  if (status === 402) throw new SpeechError("Aqua Voice: API の支払い設定（billing）が有効でない", 402);
  if (status === 429) throw new SpeechError("Aqua Voice: 混み合っている", 429);
  if (status < 200 || status >= 300) throw new SpeechError(`Aqua Voice に届かない（HTTP ${status}）`);
  return (body?.text ?? "").trim();
}

/** Typeless の transcribe: 言い淀みや言い直しを整えた文章が返る。5 分・50MB まで。前払い残高制 */
export const typeless: SpeechAdapter = {
  id: "typeless",
  label: "Typeless",
  keyField: "typelessKey",
  configured: (cfg) => !!cfg.typelessKey,
  async recognize(wav, cfg, f = fetch) {
    const form = new FormData();
    form.set("model", cfg.typelessModel || "typeless-1.0-pro");
    if (lang(cfg)) form.set("language", lang(cfg));
    form.set("audio", wavBlob(wav), "audio.wav");
    const res = await f("https://api.typelessapi.com/v1/transcribe", { method: "POST", headers: { Authorization: `Token ${cfg.typelessKey}` }, body: form, signal: AbortSignal.timeout(30_000) });
    return typelessText(res.status, await res.json().catch(() => null));
  },
};

export function typelessText(status: number, body: { result?: { transcript?: string }; error?: { code?: string; message?: string } } | null): string {
  const code = body?.error?.code;
  if (code === "MISSING_API_KEY" || code === "INVALID_API_KEY" || status === 401) throw new SpeechError("Typeless: キーが正しくない", 401);
  if (code === "INSUFFICIENT_BALANCE" || status === 402) throw new SpeechError("Typeless: 残高がない（コンソールでチャージ）", 402);
  if (code === "ACCOUNT_SUSPENDED" || status === 403) throw new SpeechError("Typeless: アカウントが止まっている", 403);
  if (status === 429) throw new SpeechError("Typeless: 混み合っている", 429);
  if (status < 200 || status >= 300) throw new SpeechError(`Typeless に届かない（HTTP ${status}）`);
  return (body?.result?.transcript ?? "").trim();
}

export const ADAPTERS: SpeechAdapter[] = [amivoice, aqua, typeless];

/** 画面から入れたキー（DB）を、環境変数より優先して設定に重ねる。無ければ環境変数のまま */
export interface KeyStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
}
const KEY_FIELD: Record<string, KeyField> = Object.fromEntries(ADAPTERS.map((a) => [a.id, a.keyField]));
const dbKey = (id: string) => `speech_key_${id}`;

export function withStoredKeys(cfg: Config, store: KeyStore): Config {
  const out = { ...cfg };
  for (const [id, field] of Object.entries(KEY_FIELD)) out[field] = store.get(dbKey(id)) || cfg[field];
  return out;
}

/** 一覧。キーそのものは返さない（末尾 4 文字だけ） */
export function speechEngines(cfg: Config, store?: KeyStore) {
  return ADAPTERS.map((a) => {
    const saved = store?.get(dbKey(a.id)) ?? "";
    const eff = store ? withStoredKeys(cfg, store) : cfg;
    return {
      id: a.id,
      label: a.label,
      available: a.configured(eff),
      source: saved ? ("app" as const) : a.configured(cfg) ? ("env" as const) : ("none" as const),
      tail: saved.length >= 12 ? saved.slice(-4) : "",
    };
  });
}

export function validKey(raw: unknown): string {
  const k = typeof raw === "string" ? raw.trim() : "";
  if (k.length < 8 || k.length > 200 || !/^[\x21-\x7e]+$/.test(k)) throw new SpeechError("キーの形が正しくない（半角英数字と記号、8〜200 文字）", 400);
  return k;
}

export function saveKey(id: string, raw: unknown, store: KeyStore) {
  if (!KEY_FIELD[id]) throw new SpeechError("知らない音声認識", 400);
  store.set(dbKey(id), validKey(raw));
}

export function removeKey(id: string, store: KeyStore) {
  if (!KEY_FIELD[id]) throw new SpeechError("知らない音声認識", 400);
  store.delete(dbKey(id));
}

/** 無音の短い WAV を 1 回だけ送って、キーが通るか確かめる（認証エラー以外は通ったとみなす） */
export async function testKey(id: string, cfg: Config, f?: typeof fetch): Promise<void> {
  const a = ADAPTERS.find((x) => x.id === id);
  if (a?.check && a.configured(cfg)) return a.check(cfg, f);
  const silent = new Uint8Array(44 + 16000 * 2);
  const v = new DataView(silent.buffer);
  [..."RIFF"].forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
  v.setUint32(4, silent.length - 8, true);
  [..."WAVEfmt "].forEach((c, i) => v.setUint8(8 + i, c.charCodeAt(0)));
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  [..."data"].forEach((c, i) => v.setUint8(36 + i, c.charCodeAt(0)));
  v.setUint32(40, 32000, true);
  await recognizeSpeech(id, silent, cfg, f);
}

/** 1 回に受ける音声の大きさ。16kHz・16bit なら 60 秒で約 2MB */
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

export async function recognizeSpeech(engine: string, audio: Uint8Array, cfg: Config, f?: typeof fetch): Promise<string> {
  const a = ADAPTERS.find((x) => x.id === engine);
  if (!a) throw new SpeechError("知らない音声認識", 400);
  if (!a.configured(cfg)) throw new SpeechError(`${a.label} のキーがサーバーに入っていない`, 503);
  if (!audio.byteLength) throw new SpeechError("音声が空", 400);
  if (audio.byteLength > MAX_AUDIO_BYTES) throw new SpeechError("音声が長すぎる", 413);
  return a.recognize(audio, cfg, f);
}
