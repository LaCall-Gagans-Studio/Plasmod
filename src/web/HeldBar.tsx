// 自動デプロイが root の手作業待ちで止めている変更があれば、上に「新しい版があります」と同じ形の帯を出す。
// 押すと中身（入る commit・root の手作業が要るファイル）とパスワード欄。入れると plasmod-rootd が反映し、
// 依頼の画面（#/root/ID）で結果を見られる。反映されると帯は消え、「新しい版があります」に替わる。
// パスワードはこの端末のメモリに一瞬あるだけ（保存しない）。照合は root 側。
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ing } from "./dots";
import { Sheet, SheetCard } from "./sheet";

interface Held {
  last: string;
  commit: string;
  subject: string;
  files: string[];
  count: number;
}

const CHECK_MS = 5 * 60_000;

async function fetchHeld(): Promise<Held | null> {
  try {
    const r = await fetch("/api/root/deploy-held", { cache: "no-store" });
    if (!r.ok) return null;
    return ((await r.json()) as { held?: Held | null }).held ?? null;
  } catch {
    return null;
  }
}

/** 止まっている変更。開いたとき・アプリに戻ったとき・5分ごとに確かめる */
function useHeld(): [Held | null, (h: Held | null) => void] {
  const [held, setHeld] = useState<Held | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => void fetchHeld().then((h) => alive && setHeld(h));
    load();
    const onVis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(
      () => document.visibilityState === "visible" && load(),
      CHECK_MS,
    );
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVis);
      clearInterval(t);
    };
  }, []);
  return [held, setHeld];
}

export function HeldBar() {
  const [held, setHeld] = useHeld();
  const [open, setOpen] = useState(false);
  if (!held) return null;
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="rounded-pill bg-orange-ink px-4 py-2 text-[12.5px] font-semibold text-paper shadow-lg"
      >
        root での反映待ちがあります — 押して反映
      </button>
      {/* 帯の入れ物は transform で中央に寄せているので、シートは body に出す（fixed が入れ物に縛られないように） */}
      {open &&
        createPortal(
          <HeldSheet
            held={held}
            onClose={() => setOpen(false)}
            onChanged={(h) => setHeld(h)}
            onStarted={(id) => {
              setOpen(false);
              setHeld(null);
              location.hash = `#/root/${id}`;
            }}
          />,
          document.body,
        )}
    </>
  );
}

function HeldSheet({
  held,
  onClose,
  onChanged,
  onStarted,
}: {
  held: Held;
  onClose: () => void;
  onChanged: (h: Held | null) => void;
  onStarted: (id: string) => void;
}) {
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/root/deploy-held", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commit: held.commit, password: secret }),
      });
      const body = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        id?: string;
        code?: string;
        held?: Held | null;
      };
      if (r.status === 409 && body.code === "changed") {
        onChanged(body.held ?? null); // main が進んだ。新しい内容を見せ直す
        throw new Error(body.error ?? "内容が変わった");
      }
      if (r.status === 409) {
        onChanged(null);
        onClose();
        return;
      }
      if (!r.ok || !body.ok || !body.id)
        throw new Error(body.error ?? `HTTP ${r.status}`);
      onStarted(body.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSecret("");
      setBusy(false);
    }
  };
  return (
    <Sheet label="root での反映" onClose={onClose}>
      <SheetCard className="p-4 text-[13px]">
        <div className="text-[15px] font-bold">root での反映待ち</div>
        <p className="m-0 mt-1 text-[12px] text-mute">
          root
          の部品が変わったので、自動デプロイが止まっています。止まっている間のアプリの変更（
          {held.count}件のマージ）もまとめて入ります。
        </p>
        <div className="mt-3 text-[12px] text-mute">入る commit</div>
        <div className="mt-0.5">
          <span className="font-mono text-[12px] text-ink-2">
            {held.commit.slice(0, 7)}
          </span>{" "}
          {held.subject}
        </div>
        <div className="mt-3 text-[12px] text-mute">
          root の手作業が要るファイル
        </div>
        <ul className="m-0 mt-0.5 list-none p-0 font-mono text-[12px] text-ink-2">
          {held.files.map((f) => (
            <li key={f} className="break-all">
              {f}
            </li>
          ))}
        </ul>
        <form
          className="mt-4 flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (secret && !busy) void run();
          }}
        >
          <input
            type="password"
            autoComplete="off"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            aria-label="パスワード"
            placeholder="パスワード"
            className="min-h-10 rounded-lg border border-line-2 bg-transparent px-2.5 outline-none"
          />
          {error && <div className="text-orange-ink">{error}</div>}
          <button
            type="submit"
            disabled={busy || !secret}
            className="min-h-10 rounded-pill bg-ink font-semibold text-ground disabled:opacity-40"
          >
            {busy ? ing("反映を始めています…") : "root で反映する"}
          </button>
        </form>
      </SheetCard>
    </Sheet>
  );
}
