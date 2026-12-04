// 自動デプロイが「root の手作業が要る」として止めている変更（保留）を見つける。
// 自動デプロイ（deploy/autodeploy/plasmod-deploy）と同じ決まり: 本番の commit（deployed）から main までの差に
// root の部品（broker・bridge・rootd・deploy の一部）が入っていたら、そこから先は全部止まる。
// 反映は、オーナーがアプリでパスワードを入れたときだけ plasmod-rootd が root 所有の plasmod-apply-held を呼ぶ
// （deploy/rootd/request-held.sh と同じ 1 行）。
import { existsSync, readFileSync } from "node:fs";

export const DEPLOY_STATE = process.env.PLASMOD_DEPLOY_STATE ?? "/var/lib/plasmod-deploy";
export const APPLY_HELD = process.env.PLASMOD_APPLY_HELD ?? "/usr/local/sbin/plasmod-apply-held";
/** 自動デプロイの HOLD_RE と同じ */
export const HOLD_RE = /^(broker\/|bridge\/|rootd\/|deploy\/(sudoers|systemd|tmpfiles|autodeploy|rootd|update)\/)/;
const SHA = /^[0-9a-f]{40}$/;

export interface HeldDeploy {
  /** 本番に入っている commit */
  last: string;
  /** main の先頭（反映すると入る commit） */
  commit: string;
  subject: string;
  /** root の手作業が要るファイル */
  files: string[];
  /** 止まっている commit の数 */
  count: number;
}

export type Git = (args: string[]) => Promise<string>;

/** 自動デプロイのクローンで git を動かす（読むだけ。持ち主は root なので safe.directory を付ける） */
export const repoGit =
  (repo: string): Git =>
  async (args) => {
    const p = Bun.spawn(["git", "-c", `safe.directory=${repo}`, "-C", repo, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    if (code !== 0) throw new Error(`git ${args[0]} が失敗した`);
    return out;
  };

/** 保留があれば返す。無い・自動デプロイが無い環境なら null */
export async function findHeldDeploy(state = DEPLOY_STATE, git: Git = repoGit(`${state}/repo`)): Promise<HeldDeploy | null> {
  let last: string;
  try {
    last = readFileSync(`${state}/deployed`, "utf8").trim();
  } catch {
    return null;
  }
  if (!SHA.test(last)) return null;
  const commit = (await git(["rev-parse", "origin/main"])).trim();
  if (!SHA.test(commit) || commit === last) return null;
  const files = (await git(["diff", "--name-only", last, commit]))
    .split("\n")
    .map((f) => f.trim())
    .filter((f) => HOLD_RE.test(f));
  if (!files.length) return null; // 保留の対象が無ければ自動デプロイがそのうち入れる
  const subject = (await git(["log", "-1", "--format=%s", commit])).trim();
  const count = Number((await git(["rev-list", "--count", "--first-parent", `${last}..${commit}`])).trim()) || 1;
  return { last, commit, subject, files, count };
}

/** plasmod-rootd に渡す 1 行（request-held.sh と同じ形）。commit は 40 桁の16進だけ通す */
export function applyHeldCommand(h: Pick<HeldDeploy, "last" | "commit">, apply = APPLY_HELD): string {
  if (!SHA.test(h.commit) || !SHA.test(h.last)) throw new Error("commit が不正");
  return `COMMIT=${h.commit} LAST=${h.last} ${apply}`;
}

export const applyHeldInstalled = (apply = APPLY_HELD) => existsSync(apply);
