// サーバー経由の音声入力。マイクの音を声の区切りごとに WAV にして /api/speech/recognize へ送り、返った文字を確定文として渡す。
// 途中の文は出ない（区切りごとに確定する）。キーは画面に来ない。
import type { Dictation, DictationEvents } from "./dictation";

export const NOT_ALLOWED = "マイクが許可されていない";

export const TARGET_RATE = 16000;

/** Float32 の音を 16kHz・16bit・モノの WAV にする（高い周波数は区間の平均でならして落とす） */
export function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const ratio = Math.max(1, rate / TARGET_RATE);
  const n = Math.floor(samples.length / ratio);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, TARGET_RATE, true);
  v.setUint32(28, TARGET_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to && j < samples.length; j++) sum += samples[j];
    const s = Math.max(-1, Math.min(1, sum / (to - from)));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

export interface SegmenterOptions {
  /** この音量（RMS）を超えたら声とみなす */
  threshold: number;
  /** 声のあと、この長さ（秒）静かなら区切る */
  silenceSec: number;
  /** 声の頭が切れないよう、手前に足す長さ（秒） */
  prerollSec: number;
  /** 1 つの区切りの最大の長さ（秒）。サーバーの上限より短く */
  maxSec: number;
  /** これより短い声は雑音として捨てる（秒） */
  minSpeechSec: number;
}

export const SEGMENTER_DEFAULTS: SegmenterOptions = { threshold: 0.015, silenceSec: 0.8, prerollSec: 0.3, maxSec: 50, minSpeechSec: 0.25 };

const rms = (f: Float32Array) => {
  let s = 0;
  for (let i = 0; i < f.length; i++) s += f[i] * f[i];
  return Math.sqrt(s / (f.length || 1));
};

/** 音のかたまり（フレーム）を順に受け取り、声の区切りができたら返す */
export class Segmenter {
  private pre: Float32Array[] = [];
  private preLen = 0;
  private cur: Float32Array[] | null = null;
  private curLen = 0;
  private speechLen = 0;
  private quietLen = 0;
  constructor(
    private rate: number,
    private o: SegmenterOptions = SEGMENTER_DEFAULTS,
  ) {}

  push(frame: Float32Array): Float32Array[] {
    const loud = rms(frame) >= this.o.threshold;
    const out: Float32Array[] = [];
    if (!this.cur) {
      if (loud) {
        this.cur = [...this.pre, frame];
        this.curLen = this.preLen + frame.length;
        this.speechLen = frame.length;
        this.quietLen = 0;
        this.pre = [];
        this.preLen = 0;
      } else {
        this.pre.push(frame);
        this.preLen += frame.length;
        while (this.pre.length > 1 && this.preLen - this.pre[0].length >= this.o.prerollSec * this.rate) this.preLen -= this.pre.shift()!.length;
      }
      return out;
    }
    this.cur.push(frame);
    this.curLen += frame.length;
    if (loud) {
      this.speechLen += frame.length;
      this.quietLen = 0;
    } else this.quietLen += frame.length;
    if (this.quietLen >= this.o.silenceSec * this.rate || this.curLen >= this.o.maxSec * this.rate) {
      const seg = this.take();
      if (seg) out.push(seg);
    }
    return out;
  }

  /** 止めたとき、途中の声を返す */
  flush(): Float32Array | null {
    return this.cur ? this.take() : null;
  }

  private take(): Float32Array | null {
    const frames = this.cur!;
    const speech = this.speechLen;
    this.cur = null;
    this.curLen = 0;
    this.speechLen = 0;
    this.quietLen = 0;
    if (speech < this.o.minSpeechSec * this.rate) return null;
    const all = new Float32Array(frames.reduce((a, f) => a + f.length, 0));
    let at = 0;
    for (const f of frames) {
      all.set(f, at);
      at += f.length;
    }
    return all;
  }
}

async function recognize(engine: string, wav: Uint8Array): Promise<string> {
  const res = await fetch(`/api/speech/recognize?engine=${encodeURIComponent(engine)}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav as BodyInit });
  const j = (await res.json().catch(() => null)) as { ok?: boolean; text?: string; error?: string } | null;
  if (!res.ok || !j?.ok) throw new Error(j?.error ?? `音声認識に失敗した（HTTP ${res.status}）`);
  return j.text ?? "";
}

/** engine はサーバーの音声認識の id（amivoice など） */
export function remoteDictation(engine: string, ev: DictationEvents, send: (engine: string, wav: Uint8Array) => Promise<string> = recognize): Dictation {
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let node: ScriptProcessorNode | null = null;
  let seg: Segmenter | null = null;
  let wanted = false;
  let pending = 0;
  let chain: Promise<void> = Promise.resolve();

  const enqueue = (audio: Float32Array, rate: number) => {
    const wav = encodeWav(audio, rate);
    pending++;
    ev.onPartial?.("…");
    chain = chain.then(async () => {
      try {
        const text = await send(engine, wav);
        if (text) ev.onFinal(text);
      } catch (e) {
        wanted = false;
        release();
        ev.onError?.(e instanceof Error ? e.message : String(e));
      } finally {
        if (--pending === 0) {
          ev.onPartial?.("");
          if (!wanted) ev.onState?.("off");
        }
      }
    });
  };

  const release = () => {
    node?.disconnect();
    node = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    void ctx?.close().catch(() => {});
    ctx = null;
  };

  return {
    start() {
      wanted = true;
      void (async () => {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
          if (!wanted) return release();
          const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          ctx = new Ctx();
          const rate = ctx.sampleRate;
          seg = new Segmenter(rate);
          const src = ctx.createMediaStreamSource(stream);
          node = ctx.createScriptProcessor(4096, 1, 1);
          node.onaudioprocess = (e) => {
            for (const s of seg?.push(new Float32Array(e.inputBuffer.getChannelData(0))) ?? []) enqueue(s, rate);
          };
          src.connect(node);
          node.connect(ctx.destination);
          ev.onState?.("listening");
        } catch (e) {
          wanted = false;
          release();
          const name = (e as { name?: string }).name;
          ev.onError?.(name === "NotAllowedError" || name === "SecurityError" ? NOT_ALLOWED : "マイクが使えない");
        }
      })();
    },
    stop() {
      wanted = false;
      const last = seg?.flush();
      const rate = ctx?.sampleRate ?? TARGET_RATE;
      release();
      seg = null;
      if (last) enqueue(last, rate);
      if (pending === 0) ev.onState?.("off");
    },
  };
}
