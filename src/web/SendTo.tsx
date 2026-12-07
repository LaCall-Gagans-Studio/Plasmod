// 「だれに送るか」を、宛先のアイコンで見せる（送ると、メッセージが飛んでいき、アイコンがうなずく）
import type { AgentProfile } from "../shared/types";
import { Avatar } from "./ui";

/** 宛先がエージェントのときだけ出す対象か（オーナー本人・未割り当ては宛先にならない） */
export function isAgentTarget(id: string | null | undefined): id is string {
  return !!id && !["owner", "me", "unassigned"].includes(id);
}

/** pulse が増えるたびに、飛ばす→うなずく。size は宛先アイコンの大きさ */
export function SendTo({ p, pulse = 0, size = 28, className = "" }: { p: AgentProfile; pulse?: number; size?: number; className?: string }) {
  return (
    <span className={`relative flex items-center gap-2 text-[12px] text-mute ${className}`} data-testid="send-to">
      <span aria-hidden="true">→</span>
      <span className="relative flex-none" style={{ width: size, height: size }}>
        <Avatar p={p} size={size} alive nod={pulse} />
        {pulse > 0 && (
          <span key={pulse} aria-hidden="true" className="gh-fly pointer-events-none absolute left-0 top-1/2 -mt-2 h-4 w-7 rounded-lg rounded-br-sm bg-ink" />
        )}
      </span>
      <span className="font-semibold text-ink-2">{p.name}へ</span>
    </span>
  );
}
