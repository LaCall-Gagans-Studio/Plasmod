// 設定の「セキュリティ」: root 作業の承認などで使う本人確認（パスワード / 生体認証＝指紋・顔）。
// どれを使うかは端末ごとに選ぶ（この端末にだけ残る）。plasmod-rootd はどちらも受ける。
// 「生体認証だけ」（rootd の方式 passkey）にしたときだけ、どの端末も生体認証になる。
// どの操作も plasmod-rootd が app.sock で直接受け、依頼（root 作業の表）にはしない。エージェントからは見えない・使えない。
// パスワードはこの端末のメモリに一瞬あるだけで、送ったらすぐ消す。
import { useEffect, useState } from "react";
import { ing } from "./dots";
import { ago } from "./ui";
import { KeySettings } from "./SecretMemo";
import {
  biometricLabel,
  canBiometricHere,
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
  setDeviceMethod,
  useAuthMethod,
  useDeviceMethod,
  useSecurity,
  type AuthMethod,
  type SecurityInfo,
} from "./owner-auth";

const field = "min-h-10 w-full rounded-lg border border-line-2 bg-transparent px-2.5 text-[13px] outline-none";
const card = "mx-4 flex flex-col gap-2.5 rounded-xl border border-line px-3.5 py-3 text-[13px]";
const primary = "min-h-10 rounded-pill bg-ink px-4 text-[12.5px] font-semibold text-ground disabled:opacity-40";
const MIN = 12;

function H({ children }: { children: string }) {
  return <h2 className="m-0 mx-5 mt-5 text-[12px] font-semibold text-mute">{children}</h2>;
}

const msgOf = (e: unknown) => (e instanceof Error ? (e.name === "NotAllowedError" ? "生体認証の確認がキャンセルされた" : e.message) : String(e));

/** この端末で使う方式。端末の中にだけ残すので、本人確認は要らない（rootd はどちらも受ける） */
function DeviceMethod({ info, mine }: { info: SecurityInfo; mine: string[] }) {
  const chosen = useDeviceMethod();
  const method = useAuthMethod();
  const bio = biometricLabel();
  const can = canBiometricHere();
  const onlyBio = info.method === "passkey";
  // APK はこの端末の鍵が登録済みかが分かる。ブラウザのパスキーは使うまで分からないので、鍵が 1 つでもあれば選べる
  const registeredHere = hasNativeBiometric() ? mine.length > 0 : info.passkeys.some((k) => k.kind === "webauthn");
  const bioOk = can && registeredHere;
  const opts: { id: AuthMethod; label: string; note: string; disabled: boolean }[] = [
    { id: "password", label: "パスワード", note: onlyBio ? "「生体認証だけ」のあいだは使えない" : "毎回パスワードを入れる", disabled: onlyBio },
    {
      id: "passkey",
      label: bio,
      note: !can ? "この端末では使えない" : !registeredHere ? "先に下でこの端末を登録する" : "この端末の指紋・顔で通す",
      disabled: !bioOk && !onlyBio,
    },
  ];
  return (
    <section className={card} aria-label="この端末の本人確認">
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="この端末で使う方式">
        {opts.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={method === o.id}
            disabled={o.disabled}
            onClick={() => setDeviceMethod(o.id)}
            className={`flex min-h-14 flex-col items-start justify-center rounded-lg px-3 text-left disabled:opacity-40 ${method === o.id ? "bg-ink text-paper" : "border border-line-2"}`}
          >
            <span className="font-bold">{o.label}</span>
            <span className={`text-[11px] ${method === o.id ? "opacity-80" : "text-mute"}`}>{o.note}</span>
          </button>
        ))}
      </div>
      {chosen === "passkey" && method === "password" && !onlyBio && (
        <p className="m-0 text-[11.5px] text-mute">この端末では生体認証が使えないので、パスワードで確かめます</p>
      )}
      <p className="m-0 text-[11px] text-mute">この端末（このブラウザ・この APK）にだけ残る。ほかの端末の設定は変わらない</p>
    </section>
  );
}

/** 全部の端末に効く設定: パスワードも受けるか（rootd の方式）。切り替えには本人確認が要る */
function ServerMethod({ info, method }: { info: SecurityInfo; method: AuthMethod }) {
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onlyBio = info.method === "passkey";
  const want: AuthMethod = onlyBio ? "password" : "passkey";
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await postSecurity("method", { method: want, ...(await ownerProof(method, secret, "本人確認の設定を変える")) });
    } catch (e) {
      setError(msgOf(e));
    } finally {
      setSecret("");
      setBusy(false);
    }
  };
  return (
    <details className={card}>
      <summary className="min-h-7 cursor-pointer font-semibold">全部の端末: {onlyBio ? "生体認証だけ" : "端末ごとに選ぶ（パスワードも受ける）"}</summary>
      <p className="m-0 text-[11.5px] text-mute">
        「生体認証だけ」にすると、パスワードではどの端末からも通せなくなる。生体認証が使えない端末では、承認ができなくなる
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && (method === "passkey" || secret)) void go();
        }}
      >
        <SecretInput value={secret} onChange={setSecret} className={field} placeholder="いまのパスワード" />
        <button type="submit" disabled={busy || (method === "password" && !secret) || (want === "passkey" && !info.passkeys.length)} className={primary}>
          {busy ? ing("切り替えています…") : want === "passkey" ? "生体認証だけにする" : "端末ごとに選べるように戻す"}
        </button>
      </form>
      {error && <div className="text-[12px] text-orange-ink">{error}</div>}
    </details>
  );
}

/** パスワードの変更。生体認証の端末では、いまのパスワードの代わりに指紋・顔で通す */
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

/** 生体認証（指紋・顔）の鍵の登録と一覧 */
function Passkeys({ info, method, mine }: { info: SecurityInfo; method: AuthMethod; mine: string[] }) {
  const [secret, setSecret] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const nativeOk = hasNativeBiometric();
  const webOk = hasWebAuthn();
  const bio = biometricLabel();
  const keys = info.passkeys;

  const register = async () => {
    setBusy("add");
    setMsg(null);
    try {
      // 先に本人確認（この端末の方式で）。そのあと新しい鍵を作る
      const proof = await ownerProof(method, secret, "生体認証を登録する");
      setSecret("");
      const made = nativeOk ? await enrollNative() : await enrollWebAuthn();
      try {
        const r = await postSecurity("passkey", { register: { ...made.register, name: name.trim() || (nativeOk ? "この Android" : "このブラウザ") }, ...proof });
        if (nativeOk) await pruneNativeKeys(r.passkeys.map((k) => k.id));
        setName("");
        // 登録した端末は、そのまま生体認証で通す
        setDeviceMethod("passkey");
        setMsg({ ok: true, text: `登録した。この端末は${bio}で確かめるようにした（上で戻せる）` });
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
    if (!confirm(`「${label}」の鍵を消しますか？`)) return;
    setBusy(id);
    setMsg(null);
    try {
      const pw = method === "password" ? prompt("いまのパスワード") : "";
      if (method === "password" && !pw) return;
      await postSecurity("passkey-delete", { key_id: id, ...(await ownerProof(method, pw ?? "", "生体認証の鍵を消す")) });
    } catch (e) {
      setMsg({ ok: false, text: msgOf(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={card} aria-label="生体認証の鍵">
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
                  {k.kind === "android" ? "Android の生体認証" : "パスキー"} · 登録 {ago(k.created_at * 1000)}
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
        <p className="m-0 text-[11.5px] text-orange-ink">VPS に python3-cryptography が無いので、生体認証は使えない</p>
      ) : !nativeOk && !webOk ? (
        <p className="m-0 text-[11.5px] text-mute">この端末では生体認証を登録できない（APK か、パスキーが使えるブラウザで開く）。この端末はパスワードで通す</p>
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
            {busy === "add" ? ing("登録しています…") : nativeOk ? `この端末の${bio}を登録する` : "このブラウザのパスキーを登録する"}
          </button>
          <p className="m-0 text-[11px] text-mute">
            {nativeOk
              ? "端末の中に鍵を作り、指紋か顔（端末の強い生体認証）を通したときだけ使えるようにする。鍵は端末の外に出ない。指紋・顔を登録し直すと鍵が使えなくなるので、そのときは登録し直す。カメラだけの簡易な顔認証の端末では、指紋になる"
              : "このブラウザ（または電話）のパスキーを作る。Face ID・Windows Hello の顔・指紋など、端末が持つもので確かめる。鍵は端末の外に出ない"}
          </p>
        </form>
      )}
      {msg && <div className={`text-[12px] ${msg.ok ? "text-lime-ink" : "text-orange-ink"}`}>{msg.text}</div>}
    </section>
  );
}

export function Security() {
  const info = useSecurity();
  const method = useAuthMethod();
  const [failed, setFailed] = useState(false);
  const [mine, setMine] = useState<string[]>([]);
  useEffect(() => {
    void loadSecurity(true).then(() => setFailed(false));
    const t = setTimeout(() => setFailed(true), 6000);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!info) return;
    void nativeKeyIds().then((ids) => setMine(ids.filter((id) => info.passkeys.some((k) => k.id === id))));
  }, [info]);
  const memoKeys = (
    <>
      <H>秘密のメモの鍵</H>
      <p className="m-0 mx-5 mb-2 mt-1 text-[11.5px] text-mute">メモの「E2EE & Lock」で暗号化した本文を開く鍵。root 承認のパスワードとは別で、この端末の中だけで使い、サーバーには送らない</p>
      <section className={card} aria-label="秘密のメモの鍵">
        <KeySettings />
      </section>
    </>
  );
  if (!info)
    return (
      <div className="flex flex-col pb-8 pt-1">
        <p className="mx-5 mt-4 text-[13px] text-mute">{failed ? "plasmod-rootd から読めなかった（Tailscale の入口から開いたときだけ使える）" : ing("読み込んでいます…")}</p>
        {failed && memoKeys}
      </div>
    );
  const locked = info.lock && info.lock.locked_until > Date.now() / 1000;
  return (
    <div className="flex flex-col pb-8 pt-1">
      <H>この端末の本人確認</H>
      <p className="m-0 mx-5 mb-2 mt-1 text-[11.5px] text-mute">root 作業の承認・コマンド・接続・許可リストで使う。どれも VPS の root が確かめる。端末ごとに選べる</p>
      {locked && <p className="m-0 mx-5 mb-2 text-[12px] text-orange-ink">間違いが続いたのでロック中（{new Date(info.lock!.locked_until * 1000).toLocaleTimeString("ja-JP")} まで）</p>}
      <DeviceMethod info={info} mine={mine} />
      <H>生体認証（指紋・顔）</H>
      <Passkeys info={info} method={method} mine={mine} />
      <H>パスワード</H>
      <PasswordChange method={method} />
      {memoKeys}
      <H>全部の端末</H>
      <ServerMethod info={info} method={method} />
      <p className="m-0 mx-5 mt-3 text-[11px] text-mute">
        「生体認証だけ」にしていて登録した端末をなくしたときは、VPS の端末で root になって <code>plasmod-rootd set-method password</code> を打つと、パスワードも受けるように戻る
      </p>
    </div>
  );
}
