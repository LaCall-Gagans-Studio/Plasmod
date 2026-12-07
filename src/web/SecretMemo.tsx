// 秘密のメモ（E2EE）の画面部品: 最初の設定（メモパスワードと回復コード）・開錠・鍵の設定。
// 鍵は memo-vault（この画面のメモリだけ）。メモパスワードは root 承認のパスワードとは別で、サーバーには送らない。
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { b64d, PASSWORD_MIN, type Keyring, type PrfWrap } from "../shared/memo-crypto";
import { biometricUnlockAvailable, createMemoPasskey, createNativeKey, getPrfSecret, nativeAvailable, nativeOutdated, prfUsable, removeNativeKey } from "./memo-prf";
import * as vault from "./memo-vault";
import { toast } from "./touch";

const field = "min-h-10 w-full rounded-lg border border-line-2 bg-transparent px-2.5 text-[13px] outline-none";
const primary = "min-h-10 rounded-pill bg-ink px-4 text-[12.5px] font-semibold text-ground disabled:opacity-40";
const secondary = "min-h-10 rounded-pill border border-line px-4 text-[12.5px] font-semibold text-ink-2 disabled:opacity-40";

const msgOf = (e: unknown) => (e instanceof Error ? (e.name === "NotAllowedError" ? "指紋・顔の確認がキャンセルされた" : e.message) : String(e));

export const useUnlocked = () => useSyncExternalStore(vault.subscribe, vault.isUnlocked);

/** 下からのシート */
export function Sheet({ title, onClose, children }: { title: string; onClose?: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end bg-black/40" onClick={onClose}>
      <div className="mx-auto flex max-h-[85vh] w-full max-w-[560px] flex-col gap-3 overflow-y-auto rounded-t-2xl bg-panel px-4 pb-[max(env(safe-area-inset-bottom),20px)] pt-3" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="mx-auto h-1 w-10 flex-none rounded-pill bg-line-2" />
        <div className="text-[15px] font-bold">{title}</div>
        {children}
      </div>
    </div>
  );
}

/** パスワード欄（保存を促さないように autoComplete を切る） */
function PwInput({ value, onChange, label, autoFocus }: { value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean }) {
  return <input type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder={label} className={field} />;
}

const WARN = (
  <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[12px] text-ink-2">
    <li>暗号化されるのは本文だけです。題・ヘッダー画像・タグ・プロジェクト・日時は、そのまま見えます。そこに知られたくないことを書かないでください</li>
    <li>メモパスワードと回復コードの両方を失うと、本文は誰にも戻せません（サーバーにも鍵はありません）</li>
    <li>E2EE & Lock のメモは、AI（エージェント）にも本文を読ませません。検索は、この端末で開いているあいだだけ使えます</li>
  </ul>
);

/** 回復コードを一度だけ見せる。控えたと答えるまで閉じない */
function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  const [ok, setOk] = useState(false);
  return (
    <>
      <p className="m-0 text-[12.5px] text-ink-2">回復コードです。メモパスワードを忘れたときの最後の手段です。<b>この画面でしか見せません</b>。パスワードマネージャーや紙に控えてください。</p>
      <div className="select-all break-all rounded-lg bg-chip px-3 py-2.5 text-center font-mono text-[15px] font-semibold tracking-wide">{code}</div>
      <button onClick={() => void navigator.clipboard?.writeText(code).then(() => toast("コピーした"), () => toast("コピーできなかった", "error"))} className={secondary}>コピーする</button>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
        控えました
      </label>
      <button disabled={!ok} onClick={onDone} className={primary}>閉じる</button>
    </>
  );
}

/** 最初の設定: メモパスワードを決める → 回復コード。終わると鍵は開いた状態 */
export function SetupSheet({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const short = [...pw].length < PASSWORD_MIN;
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      setCode((await vault.setup(pw)).recoveryCode);
    } catch (e) {
      setErr(msgOf(e));
    } finally {
      setBusy(false);
    }
  };
  if (code) return <Sheet title="回復コード"><RecoveryCode code={code} onDone={onDone} /></Sheet>;
  return (
    <Sheet title="E2EE & Lock を使う準備" onClose={onClose}>
      {WARN}
      <p className="m-0 text-[12.5px] text-ink-2">メモパスワードを決めてください（{PASSWORD_MIN} 文字以上。root 承認のパスワードとは別のものにしてください）。</p>
      <PwInput value={pw} onChange={setPw} label="メモパスワード" autoFocus />
      <PwInput value={again} onChange={setAgain} label="もう一度" />
      {pw && short && <p className="m-0 text-[12px] text-orange-ink">{PASSWORD_MIN} 文字以上にしてください</p>}
      {pw && !short && again && pw !== again && <p className="m-0 text-[12px] text-orange-ink">2回の入力が違います</p>}
      {err && <p className="m-0 text-[12px] text-orange-ink" role="alert">{err}</p>}
      <div className="flex gap-2">
        <button onClick={onClose} className={secondary}>やめる</button>
        <button disabled={busy || short || pw !== again} onClick={() => void go()} className={`${primary} flex-1`}>{busy ? "作っています…" : "決める"}</button>
      </div>
    </Sheet>
  );
}

/** 開錠: メモパスワード・指紋・回復コード */
export function UnlockPanel({ onUnlocked }: { onUnlocked: () => void }) {
  const [ring, setRing] = useState<Keyring | null | undefined>(undefined);
  const [mode, setMode] = useState<"password" | "recovery">("password");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    vault.loadKeyring().then((s) => setRing(s.keyring)).catch((e) => (setRing(null), setErr(msgOf(e))));
  }, []);
  const prfs = (ring?.wraps.filter((w): w is PrfWrap => w.kind === "prf") ?? []).slice(0, 4);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await f();
      setText("");
      onUnlocked();
    } catch (e) {
      setErr(msgOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-6 flex flex-col gap-3 rounded-xl border border-line px-4 py-4 text-[13px]" role="group" aria-label="E2EE & Lock のメモを開く">
      <div className="text-[14px] font-bold">🔒 このメモは暗号化されています</div>
      {ring === undefined && <p className="m-0 text-mute">読み込み中…</p>}
      {ring === null && !err && <p className="m-0 text-mute">メモの鍵がまだ設定されていません</p>}
      {ring && (
        <>
          {prfs.map((w) => (
            <button key={w.credId} disabled={busy || !prfUsable(w.credId)} onClick={() => void run(async () => vault.unlock({ kind: "prf", credId: w.credId, secret: await getPrfSecret(w.credId, b64d(w.salt)) }))} className={primary}>
              {w.label ? `指紋・顔で開く（${w.label}）` : "指紋・顔で開く"}
            </button>
          ))}
          <PwInput value={text} onChange={setText} label={mode === "password" ? "メモパスワード" : "回復コード"} />
          <div className="flex items-center gap-2">
            <button disabled={busy || !text} onClick={() => void run(() => vault.unlock(mode === "password" ? { kind: "password", password: text } : { kind: "recovery", code: text }))} className={`${primary} flex-1`}>{busy ? "開いています…" : "開く"}</button>
            <button onClick={() => (setMode(mode === "password" ? "recovery" : "password"), setText(""), setErr(null))} className="text-[12px] text-ink-2 underline">{mode === "password" ? "回復コードで開く" : "メモパスワードで開く"}</button>
          </div>
        </>
      )}
      {err && <p className="m-0 text-[12px] text-orange-ink" role="alert">{err}</p>}
    </div>
  );
}

/** メモの鍵の設定（設定 ▶ セキュリティに置く）: パスワードの変更・回復コードの作り直し・指紋の追加と削除。どれも、いまのメモパスワードを入れて確かめる */
export function KeySettings() {
  const [ring, setRing] = useState<Keyring | null | undefined>(undefined);
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const reload = () => vault.loadKeyring().then((s) => setRing(s.keyring)).catch((e) => (setRing(null), setErr(msgOf(e))));
  useEffect(() => void reload(), []);
  const current = () => ({ kind: "password" as const, password: cur });
  const act = async (f: () => Promise<void>, ok: string) => {
    setBusy(true);
    setErr(null);
    try {
      await f();
      toast(ok);
      setCur("");
      setNext("");
      await reload();
    } catch (e) {
      setErr(msgOf(e));
    } finally {
      setBusy(false);
    }
  };
  if (code) return <Sheet title="新しい回復コード"><RecoveryCode code={code} onDone={() => setCode(null)} /></Sheet>;
  const prfs = ring?.wraps.filter((w): w is PrfWrap => w.kind === "prf") ?? [];
  return (
    <>
      {ring === undefined && <p className="m-0 text-mute">読み込み中…</p>}
      {ring === null && !err && <p className="m-0 text-[13px] text-mute">まだ設定していません。メモの右上のメニュー（…）の「E2EE & Lock をかける」から始められます</p>}
      {ring && (
        <>
          <p className="m-0 text-[12.5px] text-ink-2">変えるときは、いまのメモパスワードを入れてください。</p>
          <PwInput value={cur} onChange={setCur} label="いまのメモパスワード" />
          <PwInput value={next} onChange={setNext} label="新しいメモパスワード（変えるときだけ）" />
          <button disabled={busy || !cur || [...next].length < PASSWORD_MIN} onClick={() => void act(() => vault.changeMemoPassword(current(), next), "メモパスワードを変えた")} className={secondary}>メモパスワードを変える</button>
          <button disabled={busy || !cur} onClick={() => void act(async () => setCode((await vault.renewRecoveryCode(current())).recoveryCode), "回復コードを作り直した")} className={secondary}>回復コードを作り直す（古いコードは使えなくなります）</button>

          <div className="pt-2 text-[12px] font-semibold text-mute">指紋・顔で開く</div>
          {prfs.length === 0 && <p className="m-0 text-[12px] text-mute">この端末の指紋・顔で開けるようにできます。使えない端末では登録できません（そのときはメモパスワードで開きます）。</p>}
          {nativeOutdated() && <p className="m-0 text-[12px] text-orange-ink">この APK は指紋・顔で開く機能に対応していません。APK を新しい版に入れ替えてください</p>}
          {prfs.map((w) => (
            <div key={w.credId} className="flex items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{w.label || "パスキー"}{prfUsable(w.credId) ? "" : "（この端末では使えません）"}</span>
              <button disabled={busy} onClick={() => confirm("この指紋・顔での開錠をやめます。よいですか？") && void act(async () => (await vault.removePrfWrap(w.credId), removeNativeKey(w.credId)), "取り外した")} className="flex-none text-[12px] text-ink-2 underline">外す</button>
            </div>
          ))}
          <button
            disabled={busy || !biometricUnlockAvailable()}
            onClick={() =>
              void act(async () => {
                if (!cur) throw new Error("上の「いまのメモパスワード」を入れてから押してください");
                // 先に、メモパスワードが合っているかを確かめる（間違っていたら、鍵を作らない）
                await vault.unlock(current());
                const native = nativeAvailable();
                const label = native ? "この端末（APK）" : (navigator.userAgent.match(/\(([^;)]+;[^;)]+)/)?.[1] ?? "この端末").slice(0, 40);
                const r = native ? await createNativeKey() : await createMemoPasskey(label);
                try {
                  await vault.enrollPrf(current(), r.credId, r.secret, r.salt, label);
                } catch (e) {
                  removeNativeKey(r.credId);
                  throw e;
                }
              }, "指紋・顔で開けるようにした")
            }
            className={secondary}
          >
            {biometricUnlockAvailable() ? "この端末の指紋・顔を登録する" : "この端末では指紋・顔で開けません"}
          </button>
        </>
      )}
      {err && <p className="m-0 text-[12px] text-orange-ink" role="alert">{err}</p>}
    </>
  );
}

export { WARN as secretWarning };
