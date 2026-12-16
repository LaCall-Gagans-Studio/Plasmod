// メモの右下の文字数。押しても何も起きない（誤タップで本文を邪魔しない）。長押し（PC は右クリック）で数え方を選ぶ
import { useState } from "react";
import { COUNT_MODES, countLabel, loadCountMode, saveCountMode, type CountMode } from "./memo-count";
import { useLongPress } from "./touch";

export function MemoCount({ body }: { body: string }) {
  const [mode, setMode] = useState<CountMode>(loadCountMode);
  const [menu, setMenu] = useState(false);
  const press = useLongPress(() => setMenu(true));
  const pick = (m: CountMode) => {
    setMode(m);
    saveCountMode(m);
    setMenu(false);
  };
  return (
    <div className="relative">
      {menu && (
        <>
          <button type="button" aria-label="閉じる" className="fixed inset-0 z-10 cursor-default" onClick={() => setMenu(false)} />
          <div role="menu" aria-label="数え方" className="gh-rise absolute bottom-full right-0 z-20 mb-2 w-56 rounded-2xl border border-line-2 bg-panel p-1.5 shadow-xl">
            {COUNT_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="menuitemradio"
                aria-checked={m.id === mode}
                onClick={() => pick(m.id)}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] text-ink hover:bg-chip ${m.id === mode ? "font-semibold" : ""}`}
              >
                <span>{m.label}</span>
                <span className="tabular-nums text-mute">{countLabel(m.id, body)}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <div
        {...press}
        role="status"
        aria-label={`${COUNT_MODES.find((m) => m.id === mode)?.label ?? ""} ${countLabel(mode, body)}（長押しで数え方を変える）`}
        className="flex h-9 select-none items-center rounded-full bg-panel px-3 text-[12px] tabular-nums text-ink-2 shadow-lg"
        style={{ touchAction: "manipulation", WebkitTouchCallout: "none" }}
      >
        {countLabel(mode, body)}
      </div>
    </div>
  );
}
