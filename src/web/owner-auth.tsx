// 本人確認（root 作業の承認・設定の変更）。方式はパスワードか生体認証（指紋・顔）。
// どちらを使うかは端末ごとに選ぶ（この端末の localStorage）。plasmod-rootd（root）はどちらも受ける。
// ただし rootd の方式が passkey（「生体認証だけ」）のときは、どの端末も生体認証になる。
// パスワードはこの端末のメモリに一瞬あるだけ（保存しない・URL にもログにも出さない）。
// 生体認証は plasmod-rootd が出した 1 回きりの問題に、端末の鍵で署名して返す。秘密の鍵は端末の外に出ない:
//   - APK: Android Keystore の鍵（強い生体認証＝指紋か Class 3 の顔を通したときだけ使える）。window.PlasmodBiometric（MainActivity が渡す）
//   - ブラウザ: WebAuthn（パスキー。Face ID・Windows Hello の顔・指紋など、端末が持つもの）
import { useEffect, useSyncExternalStore } from "react";

/** password = パスワードを入れる / passkey = 生体認証（指紋・顔）。rootd の方式としては passkey =「生体認証だけ」 */
export type AuthMethod = "password" | "passkey";

export interface PasskeyInfo {
  id: string;
  kind: "android" | "webauthn";
  name: string;
  created_at: number;
  last_used_at: number | null;
}
export interface SecurityInfo {
  method: AuthMethod;
  password_set: boolean;
  passkey_supported: boolean;
  passkeys: PasskeyInfo[];
  lock?: { failures: number; locked_until: number; max_failures: number };
}

// ---- 方式（画面のどこからでも同じものを見る）----
let current: SecurityInfo | null = null;
let loading: Promise<void> | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function setSecurityInfo(info: SecurityInfo) {
  current = info;
  emit();
}

export function loadSecurity(force = false): Promise<void> {
  if (loading && !force) return loading;
  loading = fetch("/api/root/security", { cache: "no-store" })
    .then((r) => r.json())
    .then(async (b: { ok?: boolean } & SecurityInfo) => {
      if (!b.ok) return;
      // まだ選んでいない端末で、この端末（APK）の鍵が登録済みなら、生体認証から始める（これまで指紋で通していた端末がそのまま使える）
      if (readDevice() === null) {
        const mine = await nativeKeyIds();
        if (mine.some((id) => b.passkeys.some((k) => k.id === id))) setDeviceMethod("passkey");
      }
      setSecurityInfo(b);
    })
    .catch(() => {
      /* 読めなければパスワードのまま（rootd が違えば use_passkey で返ってくる） */
    });
  return loading;
}

export function useSecurity(): SecurityInfo | null {
  const v = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );
  useEffect(() => {
    void loadSecurity();
  }, []);
  return v;
}

// ---- この端末で使う方式（端末ごと）----
const DEVICE_KEY = "plasmod-owner-auth-device";
let device: AuthMethod | null | undefined;
function readDevice(): AuthMethod | null {
  if (device !== undefined) return device;
  try {
    const v = localStorage.getItem(DEVICE_KEY);
    device = v === "password" || v === "passkey" ? v : null;
  } catch {
    device = null;
  }
  return device;
}
/** この端末の方式を決める（この端末にだけ残る。rootd には送らない） */
export function setDeviceMethod(m: AuthMethod) {
  device = m;
  try {
    localStorage.setItem(DEVICE_KEY, m);
  } catch {
    /* 残せなければ、開いているあいだだけ */
  }
  emit();
}
export const useDeviceMethod = (): AuthMethod | null =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => readDevice(),
  );

/**
 * 実際に使う方式。
 * - rootd が「生体認証だけ」なら生体認証
 * - 鍵が 1 つも無い・この端末で生体認証が使えないなら、パスワード
 * - それ以外は、この端末で選んだもの（選んでいなければパスワード）
 */
export function effectiveMethod(info: Pick<SecurityInfo, "method" | "passkeys"> | null, device: AuthMethod | null, canBiometric: boolean): AuthMethod {
  if (!info) return "password";
  if (info.method === "passkey") return "passkey";
  if (!info.passkeys.length || !canBiometric) return "password";
  return device ?? "password";
}

export const canBiometricHere = () => hasNativeBiometric() || hasWebAuthn();

export const useAuthMethod = (): AuthMethod => effectiveMethod(useSecurity(), useDeviceMethod(), canBiometricHere());

// ---- 端末の鍵 ----
interface NativeBio {
  available(): boolean;
  keys(): string; // [{alias, publicKey}]
  enroll(): string; // {alias, publicKey} か {error}
  sign(reqId: string, alias: string, dataB64: string, title: string): void;
  remove(alias: string): void;
  kinds?(): string; // {fingerprint, face, setting}。古い APK には無い
}
declare global {
  interface Window {
    PlasmodBiometric?: NativeBio;
    __plasmodBio?: (r: { id: string; ok: boolean; signature?: string; error?: string }) => void;
  }
}

const native = (): NativeBio | null => {
  try {
    const n = typeof window !== "undefined" ? window.PlasmodBiometric : undefined;
    return n && n.available() ? n : null;
  } catch {
    return null;
  }
};
export const hasNativeBiometric = () => native() !== null;

/** 端末が教える生体認証の種類から、画面に出す名前を決める（純関数。テストから使う） */
export function biometricName(k: { fingerprint?: boolean; face?: boolean; setting?: string } | null): string {
  if (k?.setting) return k.setting;
  if (k?.fingerprint && k?.face) return "指紋・顔";
  if (k?.face) return "顔";
  if (k?.fingerprint) return "指紋";
  return "生体認証（指紋・顔）";
}

/** この端末で使う生体認証の名前。APK は端末に聞く。ブラウザは分からないので「生体認証」 */
export function biometricLabel(): string {
  const n = native();
  if (!n) return "生体認証（指紋・顔）";
  try {
    return biometricName(n.kinds ? JSON.parse(n.kinds()) : { fingerprint: true });
  } catch {
    return "生体認証（指紋・顔）";
  }
}
export const hasWebAuthn = () => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials && window.isSecureContext;

const b64u = (b: ArrayBuffer | Uint8Array) => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
/** plasmod-rootd と同じ鍵の id（公開鍵 SPKI の SHA-256 の先頭 16 桁） */
async function keyIdOf(spkiB64: string) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", fromB64(spkiB64)));
  return Array.from(h, (x) => x.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

interface LocalKey {
  alias: string;
  publicKey: string;
  id: string;
}
async function localKeys(n: NativeBio): Promise<LocalKey[]> {
  let list: { alias: string; publicKey: string }[] = [];
  try {
    list = JSON.parse(n.keys());
  } catch {
    list = [];
  }
  return Promise.all(list.map(async (k) => ({ ...k, id: await keyIdOf(k.publicKey) })));
}

let seq = 0;
function nativeSign(n: NativeBio, alias: string, data: Uint8Array, title: string): Promise<Uint8Array> {
  const id = `s${Date.now()}-${++seq}`;
  return new Promise((resolve, reject) => {
    const prev = window.__plasmodBio;
    window.__plasmodBio = (r) => {
      if (r.id !== id) return prev?.(r);
      window.__plasmodBio = prev;
      if (r.ok && r.signature) resolve(fromB64(r.signature));
      else reject(new Error(r.error || "生体認証で確かめられなかった"));
    };
    let s = "";
    for (const x of data) s += String.fromCharCode(x);
    n.sign(id, alias, btoa(s), title);
  });
}

const PREFIX = new TextEncoder().encode("plasmod-owner-auth\0");
const withPrefix = (c: Uint8Array) => {
  const out = new Uint8Array(PREFIX.length + c.length);
  out.set(PREFIX);
  out.set(c, PREFIX.length);
  return out;
};

interface Challenge {
  challenge_id: string;
  challenge: string;
  keys: { id: string; kind: string; credential_id?: string }[];
}
async function getChallenge(): Promise<Challenge> {
  const r = await fetch("/api/root/security/challenge", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const b = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string } & Challenge;
  if (!b.ok) throw new Error(b.error ?? `HTTP ${r.status}`);
  return b;
}

/** 生体認証（指紋・顔）で、plasmod-rootd の問題に答える */
async function passkeyProof(title: string): Promise<Record<string, unknown>> {
  const ch = await getChallenge();
  const c = fromB64(ch.challenge);
  const n = native();
  if (n) {
    const mine = (await localKeys(n)).find((k) => ch.keys.some((x) => x.kind === "android" && x.id === k.id));
    if (mine) {
      const sig = await nativeSign(n, mine.alias, withPrefix(c), title);
      return { challenge_id: ch.challenge_id, key_id: mine.id, signature: b64u(sig) };
    }
  }
  const web = ch.keys.filter((k) => k.kind === "webauthn" && k.credential_id);
  if (!web.length || !hasWebAuthn())
    throw new Error(
      n
        ? "この端末の生体認証は登録されていない。設定のセキュリティで登録するか、この端末をパスワードにすること"
        : "このブラウザで使える生体認証の鍵が無い。設定のセキュリティで登録するか、この端末をパスワードにすること",
    );
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: c,
      rpId: location.hostname,
      allowCredentials: web.map((k) => ({ type: "public-key" as const, id: fromB64(k.credential_id!) })),
      userVerification: "required",
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("生体認証で確かめられなかった");
  const res = cred.response as AuthenticatorAssertionResponse;
  const kid = web.find((k) => k.credential_id === b64u(cred.rawId))?.id;
  if (!kid) throw new Error("登録されていない鍵が使われた");
  return {
    challenge_id: ch.challenge_id,
    key_id: kid,
    client_data: b64u(res.clientDataJSON),
    authenticator_data: b64u(res.authenticatorData),
    signature: b64u(res.signature),
  };
}

/** 送る本文に混ぜる本人確認。パスワードの方式ならそのまま、生体認証ならここで指紋・顔を求める。method は useAuthMethod / useOwnerSecret の値（端末ごと） */
export async function ownerProof(method: AuthMethod, secret: string, title = "Plasmod の本人確認"): Promise<{ password?: string; passkey?: Record<string, unknown> }> {
  if (method === "passkey") return { passkey: await passkeyProof(title) };
  return { password: secret };
}

/** 本人確認の欄の状態。パスワードの方式のときだけ入力が要る */
export function useOwnerSecret() {
  const method = useAuthMethod();
  return { method, ready: (secret: string) => method === "passkey" || !!secret };
}

/** パスワードの欄。生体認証の方式なら欄の代わりに一言だけ出す */
export function SecretInput({
  value,
  onChange,
  className,
  id,
  placeholder = "パスワード",
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  id?: string;
  placeholder?: string;
}) {
  const method = useAuthMethod();
  if (method === "passkey") return <p className="m-0 text-[12px] text-mute">押すと{biometricLabel()}で確かめます</p>;
  return (
    <input
      id={id}
      type="password"
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={placeholder}
      placeholder={placeholder}
      className={className}
    />
  );
}

// ---- 登録（設定のセキュリティから）----

/** この端末（APK）の鍵を作って、生体認証で問題に署名する。登録が済むまでは仮の鍵（失敗したら消す） */
export async function enrollNative(): Promise<{ register: Record<string, unknown>; cancel: () => void }> {
  const n = native();
  if (!n) throw new Error("この端末では生体認証が使えない");
  const made = JSON.parse(n.enroll()) as { alias?: string; publicKey?: string; error?: string };
  if (!made.alias || !made.publicKey) throw new Error(made.error || "鍵を作れなかった");
  const alias = made.alias;
  try {
    const ch = await getChallenge();
    const sig = await nativeSign(n, alias, withPrefix(fromB64(ch.challenge)), "生体認証を登録する");
    return {
      register: { kind: "android", challenge_id: ch.challenge_id, public_key: b64u(fromB64(made.publicKey)), signature: b64u(sig) },
      cancel: () => n.remove(alias),
    };
  } catch (e) {
    n.remove(alias);
    throw e;
  }
}

/** ブラウザのパスキーを作る */
export async function enrollWebAuthn(): Promise<{ register: Record<string, unknown>; cancel: () => void }> {
  if (!hasWebAuthn()) throw new Error("このブラウザではパスキーが使えない");
  const ch = await getChallenge();
  const exclude = ch.keys.filter((k) => k.kind === "webauthn" && k.credential_id).map((k) => ({ type: "public-key" as const, id: fromB64(k.credential_id!) }));
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: fromB64(ch.challenge),
      rp: { id: location.hostname, name: "Plasmod" },
      user: { id: new TextEncoder().encode("plasmod-owner"), name: "owner", displayName: "Plasmod" },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -8 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      attestation: "none",
      excludeCredentials: exclude,
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("パスキーを作れなかった");
  const res = cred.response as AuthenticatorAttestationResponse;
  const pk = res.getPublicKey?.();
  if (!pk) throw new Error("このブラウザは公開鍵を渡せない（新しいブラウザで登録すること）");
  return {
    register: {
      kind: "webauthn",
      challenge_id: ch.challenge_id,
      credential_id: b64u(cred.rawId),
      public_key: b64u(pk),
      alg: res.getPublicKeyAlgorithm(),
      client_data: b64u(res.clientDataJSON),
      authenticator_data: b64u(res.getAuthenticatorData()),
    },
    cancel: () => {
      /* ブラウザのパスキーはここからは消せない（登録されなければ使われない） */
    },
  };
}

/** 登録済みでない仮の鍵を片付ける（APK だけ） */
export async function pruneNativeKeys(registered: string[]) {
  const n = native();
  if (!n) return;
  for (const k of await localKeys(n)) if (!registered.includes(k.id)) n.remove(k.alias);
}

/** この端末の鍵（APK）が、登録済みのどれか */
export async function nativeKeyIds(): Promise<string[]> {
  const n = native();
  return n ? (await localKeys(n)).map((k) => k.id) : [];
}

export async function postSecurity(action: string, body: Record<string, unknown>): Promise<SecurityInfo & { registered?: string }> {
  const r = await fetch(`/api/root/security/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const b = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string } & SecurityInfo & { registered?: string };
  if (!b.ok) throw new Error(b.error ?? `HTTP ${r.status}`);
  setSecurityInfo(b);
  return b;
}
