// 音声入力のエンジンの選び方。端末標準（Web Speech / Android）か、サーバー経由の音声認識 API。
// 選んだものはこの端末に覚える。マイクを押すたびに読むので、切り替えはすぐ効く。
import { useState } from "react";

export const DEVICE_ENGINE = "device";
const KEY = "gh-speech-engine";

export interface EngineInfo {
  id: string;
  label: string;
  /** サーバーにキーが入っていて使える */
  available: boolean;
  /** キーの出どころ。app=画面から入れた／env=サーバーの環境変数／none=未設定 */
  source?: "app" | "env" | "none";
  /** 画面から入れたキーの末尾 4 文字（全体は返ってこない） */
  tail?: string;
  /** キーの保存・削除に本人確認（パスワードか生体認証）が要る */
  proof?: boolean;
}

/** 取り除いたエンジン。端末に残った選択は端末標準に戻す（サーバーが「知らない音声認識」と断るため） */
const REMOVED = ["amivoice"];

export function speechEngine(): string {
  try {
    const id = localStorage.getItem(KEY) || DEVICE_ENGINE;
    if (REMOVED.includes(id)) {
      localStorage.removeItem(KEY);
      return DEVICE_ENGINE;
    }
    return id;
  } catch {
    return DEVICE_ENGINE;
  }
}

export function setSpeechEngine(id: string) {
  try {
    if (id === DEVICE_ENGINE) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, id);
  } catch {
    /* 覚えられないときも、今の画面には効かせる */
  }
}

export function useSpeechEngine(): [string, (id: string) => void] {
  const [id, setId] = useState(speechEngine);
  return [
    id,
    (next) => {
      setSpeechEngine(next);
      setId(next);
    },
  ];
}

/** サーバーが持っている音声認識の一覧（端末標準は含まない） */
export async function loadEngines(): Promise<EngineInfo[]> {
  const res = await fetch("/api/speech/engines");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as EngineInfo[];
}

async function keyCall(id: string, method: "PUT" | "DELETE" | "POST", body?: unknown, path = "key"): Promise<EngineInfo[] | null> {
  const res = await fetch(`/api/speech/engines/${encodeURIComponent(id)}/${path}`, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const j = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; engines?: EngineInfo[] } | null;
  if (!res.ok || !j?.ok) throw new Error(j?.error ?? `HTTP ${res.status}`);
  return j.engines ?? null;
}

/** proof は ownerProof() の値（本人確認）。要らない環境では空 */
export const saveEngineKey = (id: string, key: string, proof: object = {}) => keyCall(id, "PUT", { key, ...proof });
export const removeEngineKey = (id: string, proof: object = {}) => keyCall(id, "DELETE", proof);
export const testEngineKey = (id: string) => keyCall(id, "POST", undefined, "test");
