// 秘密のメモ（E2EE）の暗号。WebCrypto だけで書く（ブラウザでも bun のテストでも動く）。サーバーはこのファイルの鍵を持たない。
//
// 鍵の構造:
//   マスター鍵 MK（ランダム 32 バイト）── メモごとの鍵 = HKDF(MK, "メモの id") ── AES-256-GCM で本文を暗号化
//   MK は鍵束（keyring）の中で、次の「包み」のどれからでも取り出せる:
//     password … メモパスワード（PBKDF2-SHA-256 で伸ばす）。サーバーには送らない。root 承認のパスワードとは別
//     recovery … 回復コード（160 ビットのランダム値。パスワードと指紋の両方を失ったときの最終手段）
//     prf      … パスキーの PRF 拡張が返す秘密値（指紋で開く）
//   鍵束はサーバーに置く（暗号文だけなので、サーバーが持っても MK は分からない）。
//
// 暗号化するのは本文だけ。題・ヘッダー・タグ・id・作成/更新日時・親子は平文のまま。
export const ENVELOPE_PREFIX = "plasmod-e2e:v1:";
export const PBKDF2_ITERATIONS = 600_000;
export const PASSWORD_MIN = 8;

const te = new TextEncoder();
const td = new TextDecoder();

export interface PasswordWrap {
  kind: "password";
  salt: string;
  iter: number;
  iv: string;
  ct: string;
}
export interface RecoveryWrap {
  kind: "recovery";
  salt: string;
  iv: string;
  ct: string;
}
export interface PrfWrap {
  kind: "prf";
  /** パスキーの credential id（base64url） */
  credId: string;
  /** PRF に渡す入力（毎回同じ値） */
  salt: string;
  /** この端末・パスキーの呼び名（一覧に出す） */
  label?: string;
  iv: string;
  ct: string;
}
export type Wrap = PasswordWrap | RecoveryWrap | PrfWrap;

export interface Keyring {
  v: 1;
  wraps: Wrap[];
}

/** 鍵を開ける手段。PRF は、パスキーから得た秘密値と credential id を渡す */
export type Credential =
  | { kind: "password"; password: string }
  | { kind: "recovery"; code: string }
  | { kind: "prf"; credId: string; secret: Uint8Array };

export class CryptoError extends Error {}

// ---- バイト列・base64url ----
export function b64e(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function b64d(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new CryptoError("鍵束の形が不正");
  const p = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(p + "=".repeat((4 - (p.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
/** WebCrypto の型は ArrayBuffer を求める */
const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

// ---- 回復コード（Crockford の base32。紛らわしい I L O U を使わない） ----
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function recoveryCodeFrom(bytes: Uint8Array): string {
  let bits = 0;
  let acc = 0;
  let out = "";
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(acc << (5 - bits)) & 31];
  return out.replace(/(.{4})(?=.)/g, "$1-");
}
/** 入力のゆれ（小文字・ハイフン・空白・O と 0 の取り違え）を直して、元の 20 バイトに戻す */
export function recoveryCodeParse(code: string): Uint8Array {
  const t = code.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (t.length !== 32 || [...t].some((c) => !B32.includes(c))) throw new CryptoError("回復コードの形が違う");
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const c of t) {
    acc = (acc << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out.slice(0, 20));
}

// ---- 鍵の導出 ----
/** メモパスワードの正規化（全角半角のゆれで開けなくならないように NFKC） */
const pw = (s: string) => te.encode(s.normalize("NFKC"));

async function kekFromPassword(password: string, salt: Uint8Array, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", buf(pw(password)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function kekFromSecret(secret: Uint8Array, salt: Uint8Array, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", buf(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: buf(salt), info: buf(te.encode(info)) }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const seal = async (kek: CryptoKey, mk: Uint8Array, aad: string) => {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(te.encode(aad)) }, kek, buf(mk)));
  return { iv: b64e(iv), ct: b64e(ct) };
};
const open = async (kek: CryptoKey, w: { iv: string; ct: string }, aad: string): Promise<Uint8Array> => {
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(b64d(w.iv)), additionalData: buf(te.encode(aad)) }, kek, buf(b64d(w.ct))));
  } catch {
    throw new CryptoError("開けなかった（パスワード・コードが違うか、鍵束が壊れている）");
  }
};

const aadOf = (w: { kind: string; credId?: string }) => `plasmod-keyring:v1:${w.kind}${w.credId ? `:${w.credId}` : ""}`;

export function checkPassword(password: string) {
  if ([...password.normalize("NFKC")].length < PASSWORD_MIN) throw new CryptoError(`メモパスワードは ${PASSWORD_MIN} 文字以上にしてください`);
}

async function wrapPassword(mk: Uint8Array, password: string): Promise<PasswordWrap> {
  checkPassword(password);
  const salt = rand(16);
  const w = { kind: "password" as const, salt: b64e(salt), iter: PBKDF2_ITERATIONS };
  return { ...w, ...(await seal(await kekFromPassword(password, salt, w.iter), mk, aadOf(w))) };
}
async function wrapRecovery(mk: Uint8Array, code: Uint8Array): Promise<RecoveryWrap> {
  const salt = rand(16);
  const w = { kind: "recovery" as const, salt: b64e(salt) };
  return { ...w, ...(await seal(await kekFromSecret(code, salt, "plasmod-keyring:v1:recovery"), mk, aadOf(w))) };
}
export async function wrapPrf(mk: Uint8Array, credId: string, secret: Uint8Array, salt: Uint8Array, label?: string): Promise<PrfWrap> {
  if (secret.length < 32) throw new CryptoError("PRF の値が短い");
  const w = { kind: "prf" as const, credId, salt: b64e(salt), ...(label ? { label } : {}) };
  return { ...w, ...(await seal(await kekFromSecret(secret, salt, "plasmod-keyring:v1:prf"), mk, aadOf(w))) };
}

/** 包みから MK の生のバイトを取り出す（鍵束の組み替えにだけ使う。使ったらすぐ捨てる） */
async function unwrapRaw(ring: Keyring, cred: Credential): Promise<Uint8Array> {
  if (cred.kind === "password") {
    // 同じ種類の包みは1つだけ（パスワードは変えるときに置き換える）
    const w = ring.wraps.find((x): x is PasswordWrap => x.kind === "password");
    if (!w) throw new CryptoError("メモパスワードは設定されていない");
    return open(await kekFromPassword(cred.password, b64d(w.salt), w.iter), w, aadOf(w));
  }
  if (cred.kind === "recovery") {
    const w = ring.wraps.find((x): x is RecoveryWrap => x.kind === "recovery");
    if (!w) throw new CryptoError("回復コードは使えない");
    return open(await kekFromSecret(recoveryCodeParse(cred.code), b64d(w.salt), "plasmod-keyring:v1:recovery"), w, aadOf(w));
  }
  const w = ring.wraps.find((x): x is PrfWrap => x.kind === "prf" && x.credId === cred.credId);
  if (!w) throw new CryptoError("このパスキーは登録されていない");
  return open(await kekFromSecret(cred.secret, b64d(w.salt), "plasmod-keyring:v1:prf"), w, aadOf(w));
}

/** MK をメモの鍵の元として取り込む（取り出せない形で、メモリにだけ持つ） */
const importMk = (mk: Uint8Array) => crypto.subtle.importKey("raw", buf(mk), "HKDF", false, ["deriveKey"]);

/** 手元の MK（開いたあとの鍵）。外には出せない */
export type MasterKey = CryptoKey;

// ---- 鍵束の作成・取り出し・組み替え ----
export interface Created {
  keyring: Keyring;
  /** 一度だけ画面に出す。サーバーにも保存しない */
  recoveryCode: string;
  master: MasterKey;
}

export async function createKeyring(password: string): Promise<Created> {
  checkPassword(password);
  const mk = rand(32);
  const code = rand(20);
  const keyring: Keyring = { v: 1, wraps: [await wrapPassword(mk, password), await wrapRecovery(mk, code)] };
  const master = await importMk(mk);
  mk.fill(0);
  return { keyring, recoveryCode: recoveryCodeFrom(code), master };
}

export async function unlockKeyring(ring: Keyring, cred: Credential): Promise<MasterKey> {
  const mk = await unwrapRaw(ring, cred);
  try {
    return await importMk(mk);
  } finally {
    mk.fill(0);
  }
}

/** メモパスワードを変える（今の資格が要る）。回復コードは変わらない */
export async function changePassword(ring: Keyring, current: Credential, next: string): Promise<Keyring> {
  const mk = await unwrapRaw(ring, current);
  try {
    return { v: 1, wraps: [...ring.wraps.filter((w) => w.kind !== "password"), await wrapPassword(mk, next)] };
  } finally {
    mk.fill(0);
  }
}

/** 回復コードを作り直す（今の資格が要る）。古いコードは使えなくなる */
export async function renewRecovery(ring: Keyring, current: Credential): Promise<{ keyring: Keyring; recoveryCode: string }> {
  const mk = await unwrapRaw(ring, current);
  try {
    const code = rand(20);
    return { keyring: { v: 1, wraps: [...ring.wraps.filter((w) => w.kind !== "recovery"), await wrapRecovery(mk, code)] }, recoveryCode: recoveryCodeFrom(code) };
  } finally {
    mk.fill(0);
  }
}

/** 指紋（パスキーの PRF）で開けるようにする。同じパスキーは置き換え */
export async function addPrf(ring: Keyring, current: Credential, credId: string, secret: Uint8Array, salt: Uint8Array, label?: string): Promise<Keyring> {
  const mk = await unwrapRaw(ring, current);
  try {
    return { v: 1, wraps: [...ring.wraps.filter((w) => !(w.kind === "prf" && w.credId === credId)), await wrapPrf(mk, credId, secret, salt, label)] };
  } finally {
    mk.fill(0);
  }
}

export function removePrf(ring: Keyring, credId: string): Keyring {
  return { v: 1, wraps: ring.wraps.filter((w) => !(w.kind === "prf" && w.credId === credId)) };
}

/** サーバーから来た鍵束の形を確かめる（壊れた・知らない版のものは使わない） */
export function parseKeyring(raw: unknown): Keyring {
  const bad = () => new CryptoError("鍵束の形が不正");
  if (!raw || typeof raw !== "object" || (raw as Keyring).v !== 1 || !Array.isArray((raw as Keyring).wraps)) throw bad();
  const wraps = (raw as Keyring).wraps;
  if (wraps.length < 1 || wraps.length > 12) throw bad();
  const s = (v: unknown, max = 512) => typeof v === "string" && v.length > 0 && v.length <= max && /^[A-Za-z0-9_-]+$/.test(v);
  for (const w of wraps as Wrap[]) {
    if (!w || typeof w !== "object" || !s(w.iv, 32) || !s(w.ct, 128)) throw bad();
    if (w.kind === "password") {
      if (!s(w.salt, 64) || !Number.isSafeInteger(w.iter) || w.iter < 100_000 || w.iter > 10_000_000) throw bad();
    } else if (w.kind === "recovery") {
      if (!s(w.salt, 64)) throw bad();
    } else if (w.kind === "prf") {
      if (!s(w.credId, 1024) || !s(w.salt, 128) || (w.label !== undefined && (typeof w.label !== "string" || w.label.length > 60))) throw bad();
    } else throw bad();
  }
  if (wraps.filter((w) => w.kind === "password").length !== 1) throw bad();
  return raw as Keyring;
}

// ---- メモの本文 ----
const memoAad = (id: number) => `plasmod-memo:v1:${id}`;
async function memoKey(master: MasterKey, id: number): Promise<CryptoKey> {
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new ArrayBuffer(0), info: buf(te.encode(`plasmod-memo:v1:key:${id}`)) }, master, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export const isEnvelope = (s: string) => s.startsWith(ENVELOPE_PREFIX) && s.length > ENVELOPE_PREFIX.length + 22 && /^[A-Za-z0-9_-]+$/.test(s.slice(ENVELOPE_PREFIX.length));

/** 本文を暗号化する。メモの id を暗号文に結び付けるので、別のメモの暗号文に差し替えても開けない */
export async function encryptBody(master: MasterKey, id: number, plain: string): Promise<string> {
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(te.encode(memoAad(id))) }, await memoKey(master, id), buf(te.encode(plain))));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return ENVELOPE_PREFIX + b64e(out);
}

export async function decryptBody(master: MasterKey, id: number, envelope: string): Promise<string> {
  if (!isEnvelope(envelope)) throw new CryptoError("暗号文の形が不正");
  const raw = b64d(envelope.slice(ENVELOPE_PREFIX.length));
  try {
    return td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(raw.slice(0, 12)), additionalData: buf(te.encode(memoAad(id))) }, await memoKey(master, id), buf(raw.slice(12))));
  } catch {
    throw new CryptoError("本文を開けなかった（鍵が違うか、暗号文が壊れている）");
  }
}
