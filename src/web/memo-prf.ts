// 秘密のメモを指紋で開く: パスキーの PRF 拡張（hmac-secret）から、毎回同じ秘密値を得る。
// root 承認用のパスキー（サーバーに登録して署名を検証するもの）とは別の、メモ専用のパスキー。
// サーバーには何も登録しない（credential id は鍵束の中に入れる）。この端末の指紋・顔で本人確認 → 秘密値 → 鍵束の包みを開く。
// 動くかどうかは端末・ブラウザ・パスキーの置き場所しだい（Chrome + Google パスワードマネージャー等）。APK の WebView は未確認。
import { b64d, b64e } from "../shared/memo-crypto";

const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** APK（Keystore）。WebView ではパスキー（PRF）が使えないので、端末の生体認証で包んだ秘密値を使う。credId は plasmod-memo- で始まる */
interface NativeMemo {
  available(): boolean;
  memoEnroll(): string;
  memoKeys(): string;
  memoRemove(alias: string): void;
  memoSeal(reqId: string, alias: string, secretB64: string, title: string): void;
  memoOpen(reqId: string, alias: string, blobB64: string, title: string): void;
}
export const NATIVE_PREFIX = "plasmod-memo-";
const nativeBridge = () => (typeof window === "undefined" ? undefined : (window as unknown as { PlasmodBiometric?: Partial<NativeMemo> }).PlasmodBiometric);
const nativeMemo = (): NativeMemo | null => {
  try {
    const n = nativeBridge();
    return n && typeof n.memoSeal === "function" && n.available?.() ? (n as NativeMemo) : null;
  } catch {
    return null;
  }
};
/** APK の中だが、メモの指紋開錠に対応していない古い版 */
export const nativeOutdated = () => {
  try {
    const n = nativeBridge();
    return !!n && typeof n.memoSeal !== "function";
  } catch {
    return false;
  }
};
export const nativeAvailable = () => nativeMemo() !== null;
export const isNativeCred = (credId: string) => credId.startsWith(NATIVE_PREFIX);
/** 指紋・顔で開く手段を、この端末で登録できるか */
export const biometricUnlockAvailable = () => nativeAvailable() || (!nativeBridge() && prfAvailable());
/** 鍵束にある指紋・顔の包みを、この端末で使えるか（Keystore の鍵はその端末にだけある） */
export function prfUsable(credId: string): boolean {
  const n = nativeMemo();
  if (!isNativeCred(credId)) return prfAvailable();
  if (!n) return false;
  try {
    return (JSON.parse(n.memoKeys()) as string[]).includes(credId);
  } catch {
    return false;
  }
}

let seq = 0;
const bytesToB64 = (u: Uint8Array) => {
  let s = "";
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s);
};
function nativeCall(start: (id: string) => void): Promise<Uint8Array> {
  const id = `m${Date.now()}-${++seq}`;
  return new Promise((resolve, reject) => {
    const w = window as unknown as { __plasmodBio?: (r: { id: string; ok: boolean; signature?: string; error?: string }) => void };
    const prev = w.__plasmodBio;
    w.__plasmodBio = (r) => {
      if (r.id !== id) return prev?.(r);
      w.__plasmodBio = prev;
      if (r.ok && r.signature) resolve(Uint8Array.from(atob(r.signature), (c) => c.charCodeAt(0)));
      else reject(new Error(r.error || "生体認証で確かめられなかった"));
    };
    start(id);
  });
}

/** APK: Keystore の鍵を作り、新しい秘密値を包む。鍵束には包んだもの（iv + 暗号文）を salt として置く */
export async function createNativeKey(): Promise<PrfResult> {
  const n = nativeMemo();
  if (!n) throw new PrfUnsupported("この端末では使えない");
  const made = JSON.parse(n.memoEnroll()) as { alias?: string; error?: string };
  if (!made.alias) throw new Error(made.error ?? "鍵を作れなかった");
  const secret = rand(32);
  try {
    const blob = await nativeCall((id) => n.memoSeal(id, made.alias!, bytesToB64(secret), "E2EE & Lock のメモを指紋・顔で開けるようにする"));
    return { credId: made.alias, salt: blob, secret };
  } catch (e) {
    n.memoRemove(made.alias);
    throw e;
  }
}

/** この端末の Keystore の鍵を消す（鍵束から外すとき）。無ければ何もしない */
export function removeNativeKey(credId: string) {
  if (isNativeCred(credId)) nativeMemo()?.memoRemove(credId);
}

export const prfAvailable = () => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials && window.isSecureContext;

/** この端末で指紋・顔の開錠を登録できそうか（画面の案内用）。APK は Keystore、Web はブラウザが PRF に対応しているか。
 *  ブラウザが答えないときは null（登録してみるまで分からない）。対応していてもパスキーの置き場所しだいで失敗することはある */
export async function biometricUnlockSupport(): Promise<boolean | null> {
  if (nativeBridge()) return nativeAvailable();
  if (!prfAvailable()) return false;
  const f = (window.PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean | undefined>> }).getClientCapabilities;
  if (typeof f !== "function") return null;
  try {
    const caps = await f.call(window.PublicKeyCredential);
    return typeof caps["extension:prf"] === "boolean" ? caps["extension:prf"] : null;
  } catch {
    return null;
  }
}

type PrfExt = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };
const prfOf = (c: PublicKeyCredential) => (c.getClientExtensionResults() as PrfExt).prf;

export interface PrfResult {
  credId: string;
  /** PRF に渡した入力（鍵束の包みに保存する） */
  salt: Uint8Array;
  secret: Uint8Array;
}

/** メモ専用のパスキーを作り、PRF の値まで取る。PRF に対応しない環境では PrfUnsupported */
export class PrfUnsupported extends Error {}

export async function createMemoPasskey(label: string): Promise<PrfResult> {
  if (!prfAvailable()) throw new PrfUnsupported("この環境ではパスキーを使えない");
  const salt = rand(32);
  const created = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Plasmod", id: location.hostname },
      user: { id: buf(rand(16)), name: `memo-${label}`, displayName: `メモの鍵（${label}）` },
      challenge: buf(rand(32)),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { userVerification: "required", residentKey: "required" },
      extensions: { prf: { eval: { first: buf(salt) } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!created) throw new PrfUnsupported("パスキーを作れなかった");
  const credId = b64e(new Uint8Array(created.rawId));
  const ext = prfOf(created);
  if (!ext?.enabled && !ext?.results?.first) throw new PrfUnsupported("このパスキーは PRF に対応していない");
  // 作成と同時に値が返らない実装がある。そのときは続けて 1 回使って取る
  const first = ext.results?.first;
  if (first) return { credId, salt, secret: new Uint8Array(first) };
  return { credId, salt, secret: await getPrfSecret(credId, salt) };
}

export async function getPrfSecret(credId: string, salt: Uint8Array): Promise<Uint8Array> {
  if (isNativeCred(credId)) {
    const n = nativeMemo();
    if (!n) throw new PrfUnsupported("この端末では使えない");
    return nativeCall((id) => n.memoOpen(id, credId, bytesToB64(salt), "E2EE & Lock のメモを開く"));
  }
  if (!prfAvailable()) throw new PrfUnsupported("この環境ではパスキーを使えない");
  const got = (await navigator.credentials.get({
    publicKey: {
      rpId: location.hostname,
      challenge: buf(rand(32)),
      allowCredentials: [{ type: "public-key", id: buf(b64d(credId)) }],
      userVerification: "required",
      extensions: { prf: { eval: { first: buf(salt) } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const first = got && prfOf(got)?.results?.first;
  if (!first) throw new PrfUnsupported("このパスキーは PRF の値を返さなかった");
  return new Uint8Array(first);
}
