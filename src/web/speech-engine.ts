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
}

export function speechEngine(): string {
  try {
    return localStorage.getItem(KEY) || DEVICE_ENGINE;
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
