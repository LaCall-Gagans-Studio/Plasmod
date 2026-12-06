// 秘密のメモの鍵を、この画面（タブ）のメモリにだけ持つ。ページを閉じる・一定時間さわらない・「ロック」で消える。
// 鍵はディスク（IndexedDB・localStorage）にも、サーバーにも置かない。画面（段4）はこの窓口を使う。
import {
  addPrf,
  changePassword,
  createKeyring,
  decryptBody,
  encryptBody,
  parseKeyring,
  removePrf,
  renewRecovery,
  unlockKeyring,
  type Credential,
  type Keyring,
  type MasterKey,
} from "../shared/memo-crypto";

export const AUTO_LOCK_MS = 5 * 60_000;

export interface KeyringState {
  keyring: Keyring | null;
  updatedAt: number;
}

let master: MasterKey | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((f) => f());
const arm = () => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(lock, AUTO_LOCK_MS);
};

export const isUnlocked = () => master !== null;
export function subscribe(f: () => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}
export function lock() {
  master = null;
  if (timer) clearTimeout(timer);
  timer = null;
  emit();
}
const set = (m: MasterKey) => {
  master = m;
  arm();
  emit();
};
const need = (): MasterKey => {
  if (!master) throw new Error("メモの鍵がロックされている");
  arm(); // 使っているあいだは閉じない
  return master;
};

// ---- 鍵束（サーバーに置く。暗号化されている）----
// 鍵束は暗号化されているので、この端末にも写しを置く（電波が無くても、パスワードで開けるように）
const CACHE_KEY = "plasmod-memo-keyring";
const readCache = (): KeyringState | null => {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as KeyringState;
    return { keyring: parseKeyring(j.keyring), updatedAt: Number(j.updatedAt) || 0 };
  } catch {
    return null;
  }
};
const writeCache = (s: KeyringState) => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(s));
  } catch {
    /* 置けなくても動く */
  }
};

export async function loadKeyring(): Promise<KeyringState> {
  let res: Response;
  try {
    res = await fetch("/api/memo-keyring");
  } catch (e) {
    // つながらないときだけ、この端末の写しで開く（組み替えは、つながっているときだけ）
    const cached = readCache();
    if (cached) return cached;
    throw e;
  }
  if (!res.ok) throw new Error("鍵束を読めなかった");
  const j = (await res.json()) as { keyring: unknown; updatedAt: number };
  const state = { keyring: j.keyring ? parseKeyring(j.keyring) : null, updatedAt: j.updatedAt };
  if (state.keyring) writeCache(state);
  return state;
}
async function saveKeyring(keyring: Keyring, base: number | undefined): Promise<number> {
  const r = await fetch("/api/memo-keyring", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ keyring, baseUpdatedAt: base }) });
  const j = (await r.json().catch(() => ({}))) as { updatedAt?: number; error?: string };
  if (!r.ok || typeof j.updatedAt !== "number") throw new Error(j.error ?? "鍵束を保存できなかった");
  writeCache({ keyring, updatedAt: j.updatedAt });
  return j.updatedAt;
}

/** 初めての設定: メモパスワードを決め、鍵束を作る。回復コードは今ここで一度だけ返す（保存しない） */
export async function setup(password: string): Promise<{ recoveryCode: string }> {
  const cur = await loadKeyring();
  if (cur.keyring) throw new Error("すでに設定されている");
  const made = await createKeyring(password);
  await saveKeyring(made.keyring, undefined);
  set(made.master);
  return { recoveryCode: made.recoveryCode };
}

export async function unlock(cred: Credential): Promise<void> {
  const cur = await loadKeyring();
  if (!cur.keyring) throw new Error("メモの鍵はまだ設定されていない");
  set(await unlockKeyring(cur.keyring, cred));
}

export async function changeMemoPassword(current: Credential, next: string): Promise<void> {
  const cur = await loadKeyring();
  if (!cur.keyring) throw new Error("メモの鍵はまだ設定されていない");
  await saveKeyring(await changePassword(cur.keyring, current, next), cur.updatedAt);
}

export async function renewRecoveryCode(current: Credential): Promise<{ recoveryCode: string }> {
  const cur = await loadKeyring();
  if (!cur.keyring) throw new Error("メモの鍵はまだ設定されていない");
  const r = await renewRecovery(cur.keyring, current);
  await saveKeyring(r.keyring, cur.updatedAt);
  return { recoveryCode: r.recoveryCode };
}

export async function enrollPrf(current: Credential, credId: string, secret: Uint8Array, salt: Uint8Array, label?: string): Promise<void> {
  const cur = await loadKeyring();
  if (!cur.keyring) throw new Error("メモの鍵はまだ設定されていない");
  await saveKeyring(await addPrf(cur.keyring, current, credId, secret, salt, label), cur.updatedAt);
}

export async function removePrfWrap(credId: string): Promise<void> {
  const cur = await loadKeyring();
  if (!cur.keyring) throw new Error("メモの鍵はまだ設定されていない");
  await saveKeyring(removePrf(cur.keyring, credId), cur.updatedAt);
}

// ---- 本文 ----
export const encrypt = (id: number, plain: string) => encryptBody(need(), id, plain);
export const decrypt = (id: number, envelope: string) => decryptBody(need(), id, envelope);
