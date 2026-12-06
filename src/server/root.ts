// root 作業の承認（plasmod-rootd）への中継。
// ここ（plasmod）はパスワードを保存もログもしない。ブラウザから来たものをそのまま plasmod-rootd の
// app.sock に渡すだけで、照合は root の plasmod-rootd がする。リクエストの本文は一切ログに出さない。
import { connect } from "node:net";

export interface RootReply {
  ok: boolean;
  error?: string;
  code?: string;
  [k: string]: unknown;
}

export class RootClient {
  constructor(
    private sock: string,
    private timeoutMs = 20_000,
  ) {}

  call(req: Record<string, unknown>): Promise<RootReply> {
    return new Promise((resolve, reject) => {
      const s = connect({ path: this.sock });
      let buf = "";
      let done = false;
      const finish = (f: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        s.destroy();
        f();
      };
      const timer = setTimeout(() => finish(() => reject(new Error("plasmod-rootd の返事がない"))), this.timeoutMs);
      s.setEncoding("utf8");
      s.on("connect", () => s.write(JSON.stringify(req) + "\n"));
      s.on("data", (d: string) => {
        buf += d;
        const i = buf.indexOf("\n");
        if (i < 0) return;
        try {
          const r = JSON.parse(buf.slice(0, i)) as RootReply;
          finish(() => resolve(r));
        } catch {
          finish(() => reject(new Error("plasmod-rootd の返事が読めない")));
        }
      });
      // 接続の失敗メッセージにはソケットのパスしか入らない（リクエストの中身は入らない）
      s.on("error", (e) => finish(() => reject(new Error(`plasmod-rootd に繋げない: ${(e as NodeJS.ErrnoException).code ?? "error"}`))));
      s.on("close", () => finish(() => reject(new Error("plasmod-rootd が途中で切った"))));
    });
  }
}

const ID_RE = /^[0-9]{14}-[0-9a-f]{6}$/;
export const validRootId = (id: string) => ID_RE.test(id);

/** 本人確認: パスワードか指紋の返事（どちらを使うかは plasmod-rootd が決める）。中身はここでは見ない・残さない */
export function ownerAuth(body: Record<string, unknown>) {
  const password = typeof body.password === "string" && body.password ? body.password : undefined;
  const passkey = body.passkey && typeof body.passkey === "object" && !Array.isArray(body.passkey) ? body.passkey : undefined;
  return password || passkey ? { password, passkey } : null;
}

/** plasmod-rootd の返事の code を HTTP の状態にする */
export function rootStatus(r: { code?: string }) {
  return r.code === "locked"
    ? 429
    : ["bad_password", "no_password", "bad_passkey", "use_passkey", "use_password", "forbidden"].includes(r.code ?? "")
      ? 403
      : r.code === "not_found"
        ? 404
        : 409;
}
