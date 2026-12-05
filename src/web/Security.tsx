// 設定の「セキュリティ」: root 作業の承認などで使う本人確認（パスワード / 指紋）。
// どの操作も plasmod-rootd が app.sock で直接受け、依頼（root 作業の表）にはしない。エージェントからは見えない・使えない。
// パスワードはこの端末のメモリに一瞬あるだけで、送ったらすぐ消す。
import { useEffect, useState } from "react";
import { ing } from "./dots";
import { ago } from "./ui";
import {
  enrollNative,
  enrollWebAuthn,
  hasNativeBiometric,
  hasWebAuthn,
  loadSecurity,
  nativeKeyIds,
  ownerProof,
  postSecurity,
  pruneNativeKeys,
  SecretInput,
  useSecurity,
  type AuthMethod,
} from "./owner-auth";

const field = "min-h-10 w-full rounded-lg border border-line-2 bg-transparent px-2.5 text-[13px] outline-none";
const card = "mx-4 flex flex-col gap-2.5 rounded-xl border border-line px-3.5 py-3 text-[13px]";
const primary = "min-h-10 rounded-pill bg-ink px-4 text-[12.5px] font-semibold text-ground disabled:opacity-40";
const MIN = 12;

function H({ children }: { children: string }) {
  return <h2 className="m-0 mx-5 mt-5 text-[12px] font-semibold text-mute">{children}</h2>;
}

const msgOf = (e: unknown) => (e instanceof Error ? (e.name === "NotAllowedError" ? "指紋の確認がキャンセルされた" : e.message) : String(e));

/** 方式の切り替え */
function MethodPicker({ method, hasKeys }: { method: AuthMethod; hasKeys: boolean }) {
  const [secret, setSecret] = useState("");
  const [want, setWant] = useState<AuthMethod | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (next: AuthMethod) => {
    setBusy(true);
    setError(null);
    try {
      await postSecurity("method", { method: next, ...(await ownerProof(method, secret, "本人確認の方式を変える")) });
      setWant(null);
    } catch (e) {
      setError(msgOf(e));
    } finally {
      setSecret("");
      setBusy(false);
    }
  };
  const opts: { id: AuthMethod; label: string; note: string }[] = [
    { id: "password", label: "パスワード", note: "毎回パスワードを入れる（これまでどおり）" },
    { id: "passkey", label: "指紋", note: hasKeys ? "登録した端末の指紋で通す" : "先に下で指紋を登録する" },
  ];
  return (
    <section className={card} aria-label="本人確認の方式">
      <div className="grid grid-cols-2 gap-2" role="radiogroup">
        {opts.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={method === o.id}
            disabled={busy || (o.id === "passkey" && !hasKeys)}
            onClick={() => (o.id === method ? setWant(null) : setWant(o.id))}
            className={`flex min-h-14 flex-col items-start justify-center rounded-lg px-3 text-left disabled:opacity-40 ${method === o.id ? "bg-ink text-paper" : want === o.id ? "border-2 border-ink" : "border border-line-2"}`}
          >
            <span className="font-bold">{o.label}{method === o.id ? "（いま）" : ""}</span>
            <span className={`text-[11px] ${method === o.id ? "opacity-80" : "text-mute"}`}>{o.note}</span>
          </button>
        ))}
      </div>
      {want && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && (method === "passkey" || secret)) void go(want);
          }}
        >
          <SecretInput value={secret} onChange={setSecret} className={field} placeholder="いまのパスワード" />
          <button type="submit" disabled={busy || (method === "password" && !secret)} className={primary}>
            {busy ? ing("切り替えています…") : `${want === "passkey" ? "指紋" : "パスワード"}に切り替える`}
          </button>
        </form>
      )}
      {error && <div className="text-[12px] text-orange-ink">{error}</div>}
    </section>
  );
}

/** パスワードの変更。指紋の方式のときは、いまのパスワードの代わりに指紋で通す */
function PasswordChange({ method }: { method: AuthMethod }) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const problem = next.length > 0 && next.length < MIN ? `${MIN} 文字以上にする` : again && next !== again ? "確認が一致しない" : null;
  const ready = !problem && next.length >= MIN && next === again && (method === "passkey" || !!cur);
  const save = async () => {
    setBusy(true);
    setMsg(null);
    const nw = next;
    try {
      const proof = await ownerProof(method, cur, "パスワードを変える");
      setCur("");
      setNext("");
      setAgain("");
      await postSecurity("password", { new_password: nw, ...proof });
      setMsg({ ok: true, text: "パスワードを変えた" });
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    } finally {
      setCur("");
      setBusy(false);
    }
  };
  return (
    <details className={card}>
      <summary className="min-h-7 cursor-pointer font-semibold">パスワードを変える</summary>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void save();
        }}
      >
        <p className="m-0 text-[11.5px] text-mute">VPS の root（plasmod-rootd）だけが照合・保存する。root 作業の表やエージェントには出ない</p>
        <SecretInput value={cur} onChange={setCur} className={field} placeholder="いまのパスワード" />
        <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} aria-label="新しいパスワード" placeholder={`新しいパスワード（${MIN} 文字以上）`} className={field} />
        <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} aria-label="新しいパスワード（確認）" placeholder="もう一度" className={field} />
        {problem && <div className="text-[12px] text-orange-ink">{problem}</div>}
        <button type="submit" disabled={busy || !ready} className={primary}>
          {busy ? ing("変えています…") : "変える"}
        </button>
        {msg && <div className={`text-[12px] ${msg.ok ? "text-lime-ink" : "text-orange-ink"}`}>{msg.text}</div>}
      </form>
    </details>
  );
}

/** 指紋の登録と一覧 */
function Passkeys({ method }: { method: AuthMethod }) {
  const info = useSecurity();
  const [secret, setSecret] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [mine, setMine] = useState<string[]>([]);
  const nativeOk = hasNativeBiometric();
  const webOk = hasWebAuthn();
  useEffect(() => {
    void nativeKeyIds().then(setMine);
  }, [info?.passkeys.length]);
  if (!info) return null;
  const keys = info.passkeys;

  const register = async () => {
    setBusy("add");
    setMsg(null);
    try {
      // 先に本人確認（指紋の方式なら、登録済みの指紋で）。そのあと新しい鍵を作る
      const proof = await ownerProof(method, secret, "指紋を登録する");
      setSecret("");
      const made = nativeOk ? await enrollNative() : await enrollWebAuthn();
      try {
        const r = await postSecurity("passkey", { register: { ...made.register, name: name.trim() || (nativeOk ? "この Android" : "このブラウザ") }, ...proof });
        if (nativeOk) await pruneNativeKeys(r.passkeys.map((k) => k.id));
        setName("");
        setMsg({ ok: true, text: "指紋を登録した" + (method === "password" ? "。上の「指紋」に切り替えると、承認が指紋になる" : "") });
      } catch (e) {
        made.cancel();
        throw e;
      }
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    } finally {
      setSecret("");
      setBusy(null);
    }
  };
  const remove = async (id: string, label: string) => {
    if (!confirm(`「${label}」の指紋を消しますか？`)) return;
    setBusy(id);
    setMsg(null);
    try {
      const pw = method === "password" ? prompt("いまのパスワード") : "";
      if (method === "password" && !pw) return;
      await postSecurity("passkey-delete", { key_id: id, ...(await ownerProof(method, pw ?? "", "指紋の鍵を消す")) });
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={card} aria-label="指紋">
      {keys.length === 0 ? (
        <p className="m-0 text-mute">まだ登録していない</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center gap-2 py-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">
                  {k.name}
                  {mine.includes(k.id) && <span className="ml-1.5 rounded-pill bg-lime-soft px-1.5 py-0.5 text-[10.5px] text-lime-ink">この端末</span>}
                </span>
                <span className="text-[11px] text-mute">
                  {k.kind === "android" ? "Android の指紋" : "パスキー"} · 登録 {ago(k.created_at * 1000)}
                  {k.last_used_at ? ` · 最後に使った ${ago(k.last_used_at * 1000)}` : ""}
                </span>
              </span>
              <button type="button" disabled={!!busy} onClick={() => void remove(k.id, k.name)} className="min-h-9 rounded-pill border border-line-2 px-3 text-[12px] text-ink-2 disabled:opacity-40">
                {busy === k.id ? ing("…") : "消す"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!info.passkey_supported ? (
        <p className="m-0 text-[11.5px] text-orange-ink">VPS に python3-cryptography が無いので、指紋は使えない</p>
      ) : !nativeOk && !webOk ? (
        <p className="m-0 text-[11.5px] text-mute">この端末では指紋を登録できない（APK か、パスキーが使えるブラウザで開く）</p>
      ) : (
        <form
          className="flex flex-col gap-2 border-t border-line pt-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && (method === "passkey" || secret)) void register();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} aria-label="名前" placeholder={nativeOk ? "名前（例: いつもの Android）" : "名前（例: 仕事の PC）"} className={field} />
          <SecretInput value={secret} onChange={setSecret} className={field} placeholder="いまのパスワード" />
          <button type="submit" disabled={!!busy || (method === "password" && !secret)} className={primary}>
            {busy === "add" ? ing("登録しています…") : nativeOk ? "この端末の指紋を登録する" : "このブラウザのパスキーを登録する"}
          </button>
          <p className="m-0 text-[11px] text-mute">
            {nativeOk
              ? "端末の中に鍵を作り、指紋を通したときだけ使えるようにする。鍵は端末の外に出ない。指紋を登録し直すと鍵が使えなくなるので、そのときは登録し直す"
              : "このブラウザ（または電話）のパスキーを作る。鍵は端末の外に出ない"}
          </p>
        </form>
      )}
      {msg && <div className={`text-[12px] ${msg.ok ? "text-lime-ink" : "text-orange-ink"}`}>{msg.text}</div>}
    </section>
  );
}

export function Security() {
  const info = useSecurity();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void loadSecurity(true).then(() => setFailed(false));
    const t = setTimeout(() => setFailed(true), 6000);
    return () => clearTimeout(t);
  }, []);
  if (!info) return <p className="mx-5 mt-4 text-[13px] text-mute">{failed ? "plasmod-rootd から読めなかった（Tailscale の入口から開いたときだけ使える）" : ing("読み込んでいます…")}</p>;
  const locked = info.lock && info.lock.locked_until > Date.now() / 1000;
  return (
    <div className="flex flex-col pb-8 pt-1">
      <H>本人確認の方式</H>
      <p className="m-0 mx-5 mb-2 mt-1 text-[11.5px] text-mute">root 作業の承認・コマンド・接続・許可リストで使う。どれも VPS の root が確かめる</p>
      {locked && <p className="m-0 mx-5 mb-2 text-[12px] text-orange-ink">間違いが続いたのでロック中（{new Date(info.lock!.locked_until * 1000).toLocaleTimeString("ja-JP")} まで）</p>}
      <MethodPicker method={info.method} hasKeys={info.passkeys.length > 0} />
      <H>指紋</H>
      <Passkeys method={info.method} />
      <H>パスワード</H>
      <PasswordChange method={info.method} />
      <p className="m-0 mx-5 mt-3 text-[11px] text-mute">指紋の端末をなくしたときは、VPS の端末で root になって <code>plasmod-rootd set-method password</code> を打つとパスワードに戻る</p>
    </div>
  );
}
