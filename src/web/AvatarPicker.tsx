import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AgentProfile } from "../shared/types";
import { refreshSnapshot } from "./api";
import { wardrobeList, type ManagedAgent } from "./AgentSquad";
import { Sheet, SheetCard } from "./sheet";
import { toast } from "./touch";
import { Avatar } from "./ui";

/** 新しいセッションの顔を長押ししたときに出す、着せ替えの一覧。押すとその顔に着替える（設定の「着せ替え」と同じ持ち物） */
export function AvatarPicker({ p, onClose }: { p: AgentProfile; onClose: () => void }) {
  const [a, setA] = useState<ManagedAgent | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/agents-settings")
      .then((r) => (r.ok ? (r.json() as Promise<{ agents: ManagedAgent[] }>) : Promise.reject(new Error(String(r.status)))))
      .then((b) => alive && setA(b.agents.find((x) => x.id === p.id) ?? null))
      .catch(() => alive && setA(null));
    return () => {
      alive = false;
    };
  }, [p.id]);
  const pick = async (avatar: string | null) => {
    if (!a || busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/agents-settings/${encodeURIComponent(a.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ avatar }) });
      if (!r.ok) throw new Error(`変えられなかった（${r.status}）`);
      await refreshSnapshot();
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
      setBusy(false);
    }
  };
  const list = a ? wardrobeList(a) : [];
  const color = /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : "#2f6fdb";
  const ring = (on: boolean) => ({ boxShadow: on ? `0 0 0 2px var(--color-panel), 0 0 0 4px ${color}` : "inset 0 0 0 1px var(--color-line-2)" });
  const tile = "relative flex size-14 flex-none items-center justify-center rounded-full transition-transform active:scale-95 disabled:opacity-50";
  return createPortal(
    <Sheet label={`${p.name}の顔を選ぶ`} onClose={onClose}>
      <SheetCard>
        <div className="flex flex-col gap-3 p-3.5">
          <div className="text-[15px] font-bold text-ink">{p.name}の顔を選ぶ</div>
          {a === undefined && <div className="text-[12.5px] text-mute">読み込んでいます…</div>}
          {a === null && <div className="text-[12.5px] text-mute">顔の一覧を読めませんでした</div>}
          {a && (
            <div role="radiogroup" aria-label={`${p.name}の顔`} className="flex flex-wrap items-center gap-3 py-1">
              <button role="radio" aria-checked={!a.avatar} aria-label="画像なし（頭文字）" disabled={busy} onClick={() => a.avatar && void pick(null)} className={tile} style={ring(!a.avatar)}>
                <Avatar p={{ ...a, avatar: undefined }} size={56} alive={false} />
              </button>
              {list.map((url, i) => (
                <button key={url} role="radio" aria-checked={url === a.avatar} aria-label={`顔 ${i + 1}`} disabled={busy} onClick={() => url !== a.avatar && void pick(url)} className={tile} style={ring(url === a.avatar)}>
                  <img src={url} alt="" className="block size-full rounded-full object-cover" draggable={false} />
                </button>
              ))}
            </div>
          )}
          {a && list.length === 0 && <div className="text-[12px] text-mute">着せ替えに顔がまだありません。設定のプロフィールで画像を足すと、ここから選べます</div>}
          <button onClick={onClose} className="h-11 rounded-2xl bg-chip/70 text-[14px] font-medium text-ink">閉じる</button>
        </div>
      </SheetCard>
    </Sheet>,
    document.body,
  );
}
