// 「だれに送るか」を、宛先のアイコンで見せる（送ると、メッセージが飛んでいき、アイコンがうなずく）
import type { AgentProfile } from "../shared/types";
import { Avatar } from "./ui";

/** 宛先がエージェントのときだけ出す対象か（オーナー本人・未割り当ては宛先にならない） */
export function isAgentTarget(id: string | null | undefined): id is string {
  return !!id && !["owner", "me", "unassigned"].includes(id);
}

/** pulse が増えるたびに、飛ばす→うなずく。size は宛先アイコンの大きさ */
export function SendTo({ p, pulse = 0, size = 28, className = "", onSwitch, disabled, hint }: { p: AgentProfile; pulse?: number; size?: number; className?: string; onSwitch?: () => void; disabled?: boolean; hint?: string }) {
  const face = (
    <>
      <Avatar p={p} size={size} alive nod={pulse} />
      {pulse > 0 && (
        <span key={pulse} aria-hidden="true" className="gh-fly pointer-events-none absolute left-0 top-1/2 -mt-2 h-4 w-7 rounded-lg rounded-br-sm bg-ink" />
      )}
      {onSwitch && (
        <span className="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full border border-line-2 bg-panel text-[9px] text-ink-2" aria-hidden="true">⇄</span>
      )}
    </>
  );
  return (
    <span className={`relative flex items-center gap-2 text-[12px] text-mute ${className}`} data-testid="send-to">
      <span aria-hidden="true">→</span>
      {onSwitch ? (
        <button type="button" onClick={onSwitch} disabled={disabled} aria-label={`話す相手を切り替える（いまは${p.name}）`} title="押すと話す相手が切り替わる" className="relative flex-none rounded-full disabled:cursor-default" style={{ width: size, height: size }}>
          {face}
        </button>
      ) : (
        <span className="relative flex-none" style={{ width: size, height: size }}>{face}</span>
      )}
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="font-semibold text-ink-2">{p.name}へ</span>
        {hint && <span className="text-[11px] text-mute">{hint}</span>}
      </span>
    </span>
  );
}
