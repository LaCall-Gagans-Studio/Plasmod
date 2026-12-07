// 設定の「セキュリティ」: root 作業の承認などで使う本人確認（パスワード / 生体認証＝指紋・顔）と、メモの E2EE & Lock の鍵。
// 画面では「生体認証」を 1 つにまとめ、その中で「root 承認に使う」「E2EE & Lock の開錠に使う」を選ぶ。
// 仕組みは別のまま: root 承認は署名（APK=Keystore / Web=パスキー）、メモの開錠は鍵の元になる固定値（APK=Keystore で包んだ値 / Web=PRF）。
// どれを使うかは端末ごとに選ぶ（この端末にだけ残る）。plasmod-rootd はどちらも受ける。
// 「生体認証だけ」（rootd の方式 passkey）にしたときだけ、どの端末も生体認証になる。
// どの操作も plasmod-rootd が app.sock で直接受け、依頼（root 作業の表）にはしない。エージェントからは見えない・使えない。
// パスワードはこの端末のメモリに一瞬あるだけで、送ったらすぐ消す。
import { useEffect, useState } from "react";
import { ing } from "./dots";
import { ago } from "./ui";
import { t } from "./i18n";
import { KeySettings, enrollMemoBiometric, memoErrorText, removeMemoBiometric } from "./SecretMemo";
import { biometricUnlockSupport, isNativeCred, nativeAvailable, nativeOutdated, prfUsable } from "./memo-prf";
import * as vault from "./memo-vault";
import type { Keyring, PrfWrap } from "../shared/memo-crypto";
import {
  biometricLabel,
  canBiometricHere,
  enrollNative,
  enrollWebAuthn,
  hasNativeBiometric,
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
  return <h2 className="m-0 mx-5 mt-5 text-[12px] font-semibold text-mute">{t(children)}</h2>;
}

const msgOf = (e: unknown) => (e instanceof Error ? (e.name === "NotAllowedError" ? "生体認証の確認がキャンセルされた" : e.message) : String(e));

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

/** root 承認のパスワードの変更。生体認証の端末では、いまのパスワードの代わりに指紋・顔で通す */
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
      <summary className="min-h-7 cursor-pointer font-semibold">{t("root 承認のパスワード")}</summary>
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

/** 切り替え 1 行（チェック）。押せないときは理由を出す */
function Toggle({ label, note, checked, disabled, onChange }: { label: string; note: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={`flex items-start gap-2.5 py-1 ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-1 size-4 flex-none" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold">{label}</span>
        <span className="text-[11.5px] text-mute">{note}</span>
      </span>
    </label>
  );
}

/**
 * 生体認証（指紋・顔）: この端末の指紋・顔を「root 承認」と「E2EE & Lock の開錠」のどちらに使うかを選ぶ。
 * まだ登録していない方にチェックを入れると、下の 1 つのボタンで順に両方を登録する（仕組みが別なので確認は 2 回出る）。
 * info が無い（rootd から読めない）ときは、メモの側だけ選べる。
 */
function Biometrics({ info, method, mine }: { info: SecurityInfo | null; method: AuthMethod; mine: string[] }) {
  const chosen = useDeviceMethod();
  const bio = biometricLabel();
  const nativeOk = hasNativeBiometric();
  const canRootHere = canBiometricHere();
  const onlyBio = info?.method === "passkey";
  // APK はこの端末の鍵が登録済みかが分かる。ブラウザのパスキーは使うまで分からないので、鍵が 1 つでもあれば登録済みとみなす
  const rootHere = !!info && (nativeOk ? mine.length > 0 : info.passkeys.some((k) => k.kind === "webauthn"));
  const rootOn = method === "passkey";

  // メモの側: 鍵束の指紋・顔の包みと、この端末で使えるか
  const [ring, setRing] = useState<Keyring | null | undefined>(undefined);
  const [memoSupport, setMemoSupport] = useState<boolean | null>(null);
  const reloadRing = () => vault.loadKeyring().then((s) => setRing(s.keyring), () => setRing(null));
  useEffect(() => {
    void reloadRing();
    void biometricUnlockSupport().then(setMemoSupport);
  }, []);
  const wraps = ring?.wraps.filter((w): w is PrfWrap => w.kind === "prf") ?? [];
  const memoHereWraps = wraps.filter((w) => prfUsable(w.credId));
  const memoHere = memoHereWraps.length > 0;

  const [wantRoot, setWantRoot] = useState(false);
  const [wantMemo, setWantMemo] = useState(false);
  const [name, setName] = useState("");
  const [rootPw, setRootPw] = useState("");
  const [memoPw, setMemoPw] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<{ ok: boolean; text: string }[]>([]);

  // root 承認の行: 押せない理由
  const rootBlock = !info
    ? "plasmod-rootd から読めないので、いまは選べない"
    : !info.passkey_supported
      ? "VPS に python3-cryptography が無いので、使えない"
      : !canRootHere
        ? "この端末では登録できない（APK か、パスキーが使えるブラウザで開く）。パスワードで通す"
        : onlyBio
          ? "「生体認証だけ」のあいだは、外せない（下の「全部の端末」で戻せる）"
          : null;
  const rootNote = rootBlock ?? (rootHere ? (rootOn ? `root 作業の承認を、この端末の${bio}で通す` : "登録済み。チェックすると、パスワードの代わりに使う") : "まだ登録していない。チェックして、下のボタンで登録する");

  // メモの行: 押せない理由（Web で PRF が使えない端末・古い APK・まだ使っていない）
  const memoBlock = nativeOutdated()
    ? "この APK は対応していない。APK を新しい版に入れ替える"
    : memoSupport === false
      ? nativeAvailable() || hasNativeBiometric()
        ? "この端末では使えない。メモはメモパスワードで開く"
        : "このブラウザはパスキーの PRF（鍵の元になる値を返す機能）に対応していないので使えない。メモはメモパスワードで開く"
      : ring === undefined
        ? "読み込んでいます…"
        : ring === null
          ? "まだ E2EE & Lock を使っていない（メモの右上のメニューから始める）"
          : null;
  const memoNote = memoBlock ?? (memoHere ? `E2EE & Lock のメモを、この端末の${bio}で開ける` : "まだ登録していない。チェックして、下のボタンで登録する");

  const pendingRoot = wantRoot && !rootHere && !rootBlock;
  const pendingMemo = wantMemo && !memoHere && !memoBlock;
  const needRootPw = pendingRoot && method === "password";

  const onRoot = (on: boolean) => {
    setMsgs([]);
    if (on) return rootHere ? setDeviceMethod("passkey") : setWantRoot(true);
    setWantRoot(false);
    setDeviceMethod("password");
  };
  const onMemo = async (on: boolean) => {
    setMsgs([]);
    if (on) return void setWantMemo(true);
    setWantMemo(false);
    if (!memoHere) return;
    const names = memoHereWraps.map((w) => `「${w.label || "パスキー"}」`).join("");
    if (!confirm(`${names}の指紋・顔での開錠をやめます（メモはメモパスワードで開けます）。よいですか？`)) return;
    setBusy("memo-off");
    try {
      for (const w of memoHereWraps) await removeMemoBiometric(w.credId);
      setMsgs([{ ok: true, text: "E2EE & Lock の指紋・顔での開錠をやめた" }]);
    } catch (e) {
      setMsgs([{ ok: false, text: `E2EE & Lock: ${memoErrorText(e)}` }]);
    } finally {
      setBusy(null);
      await reloadRing();
    }
  };

  /** root 承認の鍵を登録する。先にこの端末の方式で本人確認し、そのあと新しい鍵を作る */
  const registerRoot = async () => {
    const proof = await ownerProof(method, rootPw, "生体認証を登録する");
    setRootPw("");
    const made = nativeOk ? await enrollNative() : await enrollWebAuthn();
    try {
      const r = await postSecurity("passkey", { register: { ...made.register, name: name.trim() || (nativeOk ? "この Android" : "このブラウザ") }, ...proof });
      if (nativeOk) await pruneNativeKeys(r.passkeys.map((k) => k.id));
      setName("");
      // 登録した端末は、そのまま生体認証で通す
      setDeviceMethod("passkey");
    } catch (e) {
      made.cancel();
      throw e;
    }
  };

  /** チェックした方を順に登録する。片方が失敗しても、もう片方は続ける。失敗した方だけ理由を出す */
  const register = async () => {
    setBusy("add");
    setMsgs([]);
    const out: { ok: boolean; text: string }[] = [];
    if (pendingRoot) {
      try {
        await registerRoot();
        setWantRoot(false);
        out.push({ ok: true, text: `root 承認: 登録した。この端末は${bio}で確かめる` });
      } catch (e) {
        out.push({ ok: false, text: `root 承認: ${msgOf(e)}` });
      }
    }
    if (pendingMemo) {
      try {
        await enrollMemoBiometric(memoPw);
        setWantMemo(false);
        out.push({ ok: true, text: "E2EE & Lock: 登録した。メモを指紋・顔で開ける" });
      } catch (e) {
        out.push({ ok: false, text: `E2EE & Lock: ${memoErrorText(e)}` });
      }
      await reloadRing();
    }
    setRootPw("");
    setMemoPw("");
    setMsgs(out);
    setBusy(null);
  };

  const removeRoot = async (id: string, label: string) => {
    if (!confirm(`「${label}」の鍵を消しますか？`)) return;
    setBusy(id);
    setMsgs([]);
    try {
      const pw = method === "password" ? prompt("いまのパスワード") : "";
      if (method === "password" && !pw) return;
      await postSecurity("passkey-delete", { key_id: id, ...(await ownerProof(method, pw ?? "", "生体認証の鍵を消す")) });
    } catch (e) {
      setMsgs([{ ok: false, text: msgOf(e) }]);
    } finally {
      setBusy(null);
    }
  };
  const removeMemo = async (w: PrfWrap) => {
    if (!confirm(`「${w.label || "パスキー"}」の指紋・顔での開錠をやめます。よいですか？`)) return;
    setBusy(w.credId);
    setMsgs([]);
    try {
      await removeMemoBiometric(w.credId);
    } catch (e) {
      setMsgs([{ ok: false, text: `E2EE & Lock: ${memoErrorText(e)}` }]);
    } finally {
      setBusy(null);
      await reloadRing();
    }
  };

  const keys = info?.passkeys ?? [];
  const count = (pendingRoot ? 1 : 0) + (pendingMemo ? 1 : 0);
  return (
    <section className={card} aria-label={t("生体認証")}>
      <p className="m-0 text-[11.5px] text-mute">この端末の{bio}を、どこで使うかを選ぶ。端末ごとの設定で、ほかの端末は変わらない</p>
      <Toggle label={t("root 承認に使う")} note={rootNote} checked={rootOn || pendingRoot} disabled={!!rootBlock || !!busy} onChange={onRoot} />
      {chosen === "passkey" && method === "password" && !onlyBio && rootHere && <p className="m-0 pl-7 text-[11.5px] text-mute">この端末では生体認証が使えないので、パスワードで確かめます</p>}
      <Toggle label={t("E2EE & Lock の開錠に使う")} note={memoNote} checked={memoHere || pendingMemo} disabled={!!memoBlock || !!busy} onChange={(on) => void onMemo(on)} />

      {count > 0 && (
        <form
          className="flex flex-col gap-2 border-t border-line pt-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && (!needRootPw || rootPw) && (!pendingMemo || memoPw)) void register();
          }}
        >
          {pendingRoot && <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} aria-label="名前" placeholder={nativeOk ? "名前（例: いつもの Android）" : "名前（例: 仕事の PC）"} className={field} />}
          {needRootPw && <SecretInput value={rootPw} onChange={setRootPw} className={field} placeholder="root 承認のパスワード" />}
          {pendingMemo && <input type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} value={memoPw} onChange={(e) => setMemoPw(e.target.value)} aria-label="メモパスワード" placeholder="メモパスワード" className={field} />}
          <button type="submit" disabled={!!busy || (needRootPw && !rootPw) || (pendingMemo && !memoPw)} className={primary}>
            {busy === "add" ? ing("登録しています…") : `この端末の${bio}を登録する`}
          </button>
          <p className="m-0 text-[11px] text-mute">
            {count === 2 ? "root 承認とメモの鍵は仕組みが別なので、指紋・顔の確認が 2 回出る。" : ""}
            {nativeOk
              ? "端末の中に鍵を作り、指紋か顔（端末の強い生体認証）を通したときだけ使えるようにする。鍵は端末の外に出ない。指紋・顔を登録し直すと鍵が使えなくなるので、そのときは登録し直す"
              : "このブラウザ（または電話）のパスキーを作る。Face ID・Windows Hello の顔・指紋など、端末が持つもので確かめる。鍵は端末の外に出ない"}
          </p>
        </form>
      )}
      {msgs.map((m, i) => (
        <div key={i} className={`text-[12px] ${m.ok ? "text-lime-ink" : "text-orange-ink"}`} role={m.ok ? "status" : "alert"}>
          {m.text}
        </div>
      ))}

      {(keys.length > 0 || wraps.length > 0) && (
        <details className="border-t border-line pt-2">
          <summary className="min-h-7 cursor-pointer text-[12.5px] font-semibold text-ink-2">{t("登録済みの鍵（ほかの端末も）")}</summary>
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {keys.map((k) => (
              <li key={k.id} className="flex items-center gap-2 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">
                    {k.name}
                    {mine.includes(k.id) && <span className="ml-1.5 rounded-pill bg-lime-soft px-1.5 py-0.5 text-[10.5px] text-lime-ink">この端末</span>}
                  </span>
                  <span className="text-[11px] text-mute">
                    root 承認 · {k.kind === "android" ? "Android の生体認証" : "パスキー"} · 登録 {ago(k.created_at * 1000)}
                    {k.last_used_at ? ` · 最後に使った ${ago(k.last_used_at * 1000)}` : ""}
                  </span>
                </span>
                <button type="button" disabled={!!busy} onClick={() => void removeRoot(k.id, k.name)} className="min-h-9 rounded-pill border border-line-2 px-3 text-[12px] text-ink-2 disabled:opacity-40">
                  {busy === k.id ? ing("…") : "消す"}
                </button>
              </li>
            ))}
            {wraps.map((w) => (
              <li key={w.credId} className="flex items-center gap-2 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">
                    {w.label || "パスキー"}
                    {isNativeCred(w.credId) && prfUsable(w.credId) && <span className="ml-1.5 rounded-pill bg-lime-soft px-1.5 py-0.5 text-[10.5px] text-lime-ink">この端末</span>}
                  </span>
                  <span className="text-[11px] text-mute">E2EE &amp; Lock の開錠 · {isNativeCred(w.credId) ? "Android の生体認証" : "パスキー（PRF）"}{prfUsable(w.credId) ? "" : " · この端末では使えない"}</span>
                </span>
                <button type="button" disabled={!!busy} onClick={() => void removeMemo(w)} className="min-h-9 rounded-pill border border-line-2 px-3 text-[12px] text-ink-2 disabled:opacity-40">
                  {busy === w.credId ? ing("…") : "外す"}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** パスワード: root 承認のパスワードとメモパスワードは別物。違いを 1 行で見せる */
function Passwords({ method }: { method: AuthMethod | null }) {
  return (
    <>
      <H>パスワード</H>
      <p className="m-0 mx-5 mb-2 mt-1 text-[11.5px] text-mute">
        2 つは別物。<b>root 承認のパスワード</b>は VPS の root が照合する。<b>メモパスワード</b>は E2EE &amp; Lock の鍵で、この端末の中だけで使い、サーバーには送らない
      </p>
      <div className="flex flex-col gap-2">
        {method && <PasswordChange method={method} />}
        <details className={card}>
          <summary className="min-h-7 cursor-pointer font-semibold">{t("メモパスワード（E2EE & Lock）")}</summary>
          <KeySettings />
        </details>
      </div>
    </>
  );
}

export function Security() {
  const info = useSecurity();
  const method = useAuthMethod();
  const [failed, setFailed] = useState(false);
  const [mine, setMine] = useState<string[]>([]);
  useEffect(() => {
    void loadSecurity(true).then(() => setFailed(false));
    const timer = setTimeout(() => setFailed(true), 6000);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!info) return;
    void nativeKeyIds().then((ids) => setMine(ids.filter((id) => info.passkeys.some((k) => k.id === id))));
  }, [info]);
  if (!info)
    return (
      <div className="flex flex-col pb-8 pt-1">
        <p className="mx-5 mt-4 text-[13px] text-mute">{failed ? "plasmod-rootd から読めなかった（Tailscale の入口から開いたときだけ使える）" : ing("読み込んでいます…")}</p>
        {failed && (
          <>
            <H>生体認証</H>
            <Biometrics info={null} method={method} mine={[]} />
            <Passwords method={null} />
          </>
        )}
      </div>
    );
  const locked = info.lock && info.lock.locked_until > Date.now() / 1000;
  return (
    <div className="flex flex-col pb-8 pt-1">
      {locked && <p className="m-0 mx-5 mb-2 mt-4 text-[12px] text-orange-ink">間違いが続いたのでロック中（{new Date(info.lock!.locked_until * 1000).toLocaleTimeString("ja-JP")} まで）</p>}
      <H>生体認証</H>
      <p className="m-0 mx-5 mb-2 mt-1 text-[11.5px] text-mute">root 作業の承認（コマンド・接続・許可リスト）は VPS の root が確かめる。チェックしないものは、パスワードで通す</p>
      <Biometrics info={info} method={method} mine={mine} />
      <Passwords method={method} />
      <H>全部の端末</H>
      <ServerMethod info={info} method={method} />
      <p className="m-0 mx-5 mt-3 text-[11px] text-mute">
        「生体認証だけ」にしていて登録した端末をなくしたときは、VPS の端末で root になって <code>plasmod-rootd set-method password</code> を打つと、パスワードも受けるように戻る
      </p>
    </div>
  );
}
