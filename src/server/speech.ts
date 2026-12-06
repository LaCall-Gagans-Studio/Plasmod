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

export interface SpeechAdapter {
  id: string;
  label: string;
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

export const ADAPTERS: SpeechAdapter[] = [amivoice];

export function speechEngines(cfg: Config) {
  return ADAPTERS.map((a) => ({ id: a.id, label: a.label, available: a.configured(cfg) }));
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
