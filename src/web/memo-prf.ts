// 秘密のメモを指紋で開く: パスキーの PRF 拡張（hmac-secret）から、毎回同じ秘密値を得る。
// root 承認用のパスキー（サーバーに登録して署名を検証するもの）とは別の、メモ専用のパスキー。
// サーバーには何も登録しない（credential id は鍵束の中に入れる）。この端末の指紋・顔で本人確認 → 秘密値 → 鍵束の包みを開く。
// 動くかどうかは端末・ブラウザ・パスキーの置き場所しだい（Chrome + Google パスワードマネージャー等）。APK の WebView は未確認。
import { b64d, b64e } from "../shared/memo-crypto";

const buf = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export const prfAvailable = () => typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials && window.isSecureContext;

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
