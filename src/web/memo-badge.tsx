import { useSyncExternalStore } from "react";
import * as vault from "./memo-vault";

// E2EE と ロック の状態を別々に出す単色アイコン。アイコンは Lucide（ISC ライセンス, https://lucide.dev）のパスをそのまま使う。
// E2EE 化している（本文を暗号化して置いている）= 盾にチェック。ロック = 鍵が閉じていて読めない（閉じた錠）／開いている（開いた錠）。
const base = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, className: "flex-none" } as const;

export const E2eeIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} {...base}>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

export const LockIcon = ({ size = 14, open = false }: { size?: number; open?: boolean }) => (
  <svg width={size} height={size} {...base}>
    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
    <path d={open ? "M7 11V7a5 5 0 0 1 9.9-1" : "M7 11V7a5 5 0 0 1 10 0v4"} />
  </svg>
);

/** E2EE の印とロックの印を並べる。locked を渡さなければ、メモの鍵（この画面のメモリ）が閉じているかで決める（一覧用） */
export function SecretBadges({ size = 14, locked }: { size?: number; locked?: boolean }) {
  const unlocked = useSyncExternalStore(vault.subscribe, vault.isUnlocked);
  const lk = locked ?? !unlocked;
  return (
    <span className="inline-flex flex-none items-center gap-1 align-[-2px] text-mute">
      <span role="img" aria-label="E2EE" title="E2EE"><E2eeIcon size={size} /></span>
      <span role="img" aria-label={lk ? "ロック中" : "ロック解除中"} title={lk ? "ロック中" : "ロック解除中"}><LockIcon size={size} open={!lk} /></span>
    </span>
  );
}
