// サーバーとフロントで共有する型。

export type TaskStatus =
  | "triage" | "todo" | "scheduled" | "ready" | "running"
  | "blocked" | "review" | "done" | "archived";

export interface KanbanComment {
  author: string;
  body: string;
  created_at: number;
}

export interface KanbanTask {
  id: string;
  title: string;
  body: string | null;
  assignee: string | null;
  status: TaskStatus;
  priority: number;
  created_by: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
  last_heartbeat_at: number | null;
  block_kind: string | null;
  result: string | null;
  latest_comment: KanbanComment | null;
}

export interface KanbanRun {
  task_id: string;
  profile: string | null;
  started_at: number;
  last_heartbeat_at: number | null;
}

/** カードの詳細（仲介の task）。Hermes のダッシュボードのカードと同じ中身 */
export interface TaskDetail {
  task: Pick<KanbanTask, "id" | "title" | "body" | "assignee" | "status" | "priority" | "created_by" | "created_at" | "started_at" | "completed_at" | "result"> & {
    skills?: string[] | null;
    model_override?: string | null;
    provider_override?: string | null;
    last_failure_error?: string | null;
  };
  latest_summary: string | null;
  comments: KanbanComment[];
  events: { kind: string; created_at: number; run_id: number | null; detail: string | null }[];
  runs: { id: number; profile: string | null; status: string; outcome: string | null; summary: string | null; error: string | null; started_at: number; ended_at: number | null }[];
  parents: TaskRef[];
  children: TaskRef[];
  attachments: { name: string; size: number; path: string; mtime: number }[];
}

export interface TaskRef {
  id: string;
  title: string;
  status: TaskStatus | null;
  assignee: string | null;
}

/** システム画面の「定期実行」: Hermes の cron（仲介の cron）。送り先は種類だけ */
export interface CronJob {
  profile: string;
  id: string;
  name: string;
  schedule: string | null;
  kind: string | null;
  enabled: boolean;
  /** scheduled / paused / running / completed / error など（Hermes の state） */
  state: string;
  paused_reason: string | null;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  last_delivery_error: string | null;
  failure_streak: number;
  repeat: { times: number | null; completed: number };
  skills: string[];
  model: string | null;
  script: boolean;
  no_agent: boolean;
  deliver: string[];
  prompt: string | null;
}

/** VPS の systemd タイマー（systemctl list-timers）。時刻は ms、無ければ null */
export interface TimerInfo {
  unit: string;
  activates: string;
  description: string;
  /** OnCalendar= や OnUnitActiveSec= をそのまま */
  schedule: string;
  next: number | null;
  last: number | null;
  /** 起動するサービスの前回の結果（success / exit-code など） */
  result: string | null;
  /** apt・logrotate など OS 標準のもの */
  os: boolean;
}

export interface Schedules {
  hermes: CronJob[];
  timers: TimerInfo[];
  errors: { source: string; error: string }[];
  at: number;
}

/** 設定の「VPS」: systemd のサービス1つ */
export interface VpsService {
  unit: string;
  description: string;
  /** active / inactive / failed / activating … */
  active: string;
  sub: string;
  /** タイマーで動く oneshot。止まっているのが普通で、最後の結果（result）で見る */
  oneshot: boolean;
  result: string | null;
  /** 今の状態になった時刻（ms） */
  since: number | null;
  restarts: number | null;
  /** バイト */
  memory: number | null;
}

export interface VpsStatus {
  at: number;
  hostname: string;
  /** 起動してからの時間（ms） */
  uptime: number | null;
  load: [number, number, number] | null;
  cpus: number;
  /** バイト */
  mem: { total: number; used: number } | null;
  swap: { total: number; used: number } | null;
  disks: { path: string; total: number; used: number; avail: number }[];
  services: VpsService[];
  /** systemctl --state=failed のユニット（OS のものも含む） */
  failed: string[];
  /** 本番（/opt）に入っている commit */
  deployed: string | null;
  errors: { source: string; error: string }[];
}

/** 設定の VPS のグラフの1点。CPU・メモリ・ディスクは %、ネットはバイト/秒。測れなかったら null */
export interface VpsSample {
  at: number;
  cpu: number | null;
  mem: number | null;
  disk: number | null;
  net: number | null;
}

/** システム画面の「エージェント」。Hermes は仲介の agents、開発エージェントは bridge で CLAUDE.md を読む */
export interface AgentInfo {
  id: string;
  kind: RuntimeKind;
  model: string;
  /** 人格（SOUL.md / CLAUDE.md）の先頭 */
  soul: string | null;
  /** 開けるファイル（root は ファイル画面と同じ work / hermes） */
  files: { label: string; root: "work" | "hermes"; path: string }[];
  skills: { name: string; description: string; category: string; root: "work" | "hermes"; path: string }[];
  error?: string;
}

export interface Board {
  latest_event_id: number;
  tasks: KanbanTask[];
  links: { parent_id: string; child_id: string }[];
  active_runs: KanbanRun[];
  fetched_at: number;
}

/** 開発エージェント（Claude Code）が出した承認依頼。plasmod-bridge から届く。 */
export interface PermissionRequest {
  thread: string;
  request_id: string;
  tool_name: string;
  description: string;
  input_preview: string;
  thread_title: string | null;
  created_at: number;
}

/** Hermes のエージェントの承認待ち（危険なコマンドの確認）。アプリのセッションのターンから届く */
export interface HermesApproval {
  id: string;
  agent: string;
  session: string;
  runId: string;
  /** Hermes が送ってきたときだけ。返すときに同じものを付ける */
  requestId?: string;
  /** Hermes が送ってきたときだけ。canonical モードの Hermes（0.23〜）は返すときにこれが無いと 400 invalid_params（#101） */
  executionGeneration?: number;
  command: string;
  description: string;
  createdAt: number;
}

/** 「あとで」の伏せる長さ。無ければ既定（PLASMOD_SNOOZE_MIN） */
export type SnoozeKind = "3h" | "morning" | "week";

/** 受信箱のカード（エージェントが「オーナーに見てほしい」と起こしたもの）の種類 */
export type InboxKind = "confirm" | "reply" | "todo";

export type CardKind = "blocked" | "review" | "triage" | "permission" | "note" | InboxKind;

export interface CardOption {
  id: string;
  label: string;
  tone: "primary" | "default" | "muted" | "quiet" | "danger";
  /** true なら自由入力の返事が必須（「指示を付けて戻す」など） */
  needsText?: boolean;
  /** 押すと何が起きるか（ボタンの下に小さく出す） */
  hint?: string;
}

/** これより長く判断を待っているカードは、同じ種類の中で先頭に出し、一覧に「N時間待ち」と出す（メモは除く） */
export const STALE_WAIT_MS = 4 * 3600_000;

export function staleHours(c: Pick<Card, "kind" | "createdAt">, now = Date.now()): number | null {
  if (c.kind === "note") return null;
  const ms = now - c.createdAt;
  return ms >= STALE_WAIT_MS ? Math.floor(ms / 3600_000) : null;
}

/** 待っている時間の短い書き方: 1日まで「5h」、24時間を過ぎたら日で「3d」、30日を過ぎたら月で「1m」（端数は切り捨て） */
export function hoursLabel(h: number): { short: string; long: string } {
  if (h < 24) return { short: `${h}h`, long: `${h}時間` };
  const d = Math.floor(h / 24);
  if (d < 30) return { short: `${d}d`, long: `${d}日` };
  const m = Math.floor(d / 30);
  return { short: `${m}m`, long: `${m}ヶ月` };
}

export interface Card {
  key: string;
  kind: CardKind;
  agent: string;
  title: string;
  body: string;
  statusLabel: string;
  createdAt: number;
  options: CardOption[];
  taskId?: string;
  thread?: string;
  requestId?: string;
  /** 承認依頼のカード: 答えを待っているセッション（agent と合わせて #/session/<agent>/<session>）。バブルで知らせて、そのセッションを開く */
  session?: string;
  /** 受信箱のカード: 「対応する」で依頼を渡す先（プロファイル）。無ければハブ（ハブ） */
  delegate?: string;
  /** 受信箱のカード: 元の参照（タスク番号・メールの件名など）と URL */
  ref?: string;
  url?: string;
  /** 受信箱のカード: エージェントの提案（「カンバンに起こす（経理エージェント）」「など、表示用） */
  proposals?: string[];
  /** 受信箱のカード: 元の種類（mail / beeper / ops など） */
  source?: string;
  /** 「あとで」で伏せているカード: この時刻（ms）まで。一覧では薄く出す */
  snoozedUntil?: number;
  /** アプリのタスク（TASK-173）から作ったカード: タスクの番号 */
  appTaskId?: number;
  /** カンバン・承認依頼・メモのカードを記録している、BackLog のタスク（「カード＝BackLog のタスク」） */
  recordTaskId?: number;
  /** カードのタスクの番号（TASK-123）。右上に出して、押すとタスクを開く */
  recordRef?: string;
  /** タスクに親があれば、その番号と題（子だけ見ても文脈が分かるように） */
  parent?: { id: number; ref: string | null; title: string };
}

export interface AgentProfile {
  id: string;
  name: string;
  initial: string;
  color: string;
  /** 設定によっては別の名前で来ることがある（Hermes の API の宛先の名前など）。どれでもこのプロファイルとして表示する */
  aliases?: string[];
  /** 顔の画像の URL（無ければ頭文字の丸） */
  avatar?: string;
  /** 所属するチームの id（省略は DEFAULT_TEAM） */
  team?: string;
  /** 役割（図・設定で名前の下に出す短い説明） */
  role?: string;
  /** 動かす仕組み（省略は hermes） */
  runtime?: RuntimeKind;
  /** このエージェントが動く OS のユーザー（root 作業の依頼に顔を出すため） */
  osUser?: string;
}

/** エージェントをまとめるチーム */
export interface Team {
  id: string;
  name: string;
  color: string;
  /** 判断カードの「〇〇に任せる」に出すか */
  delegable: boolean;
  /** チーム旗（省略なら模様「無地」+ color 一色） */
  flag?: TeamFlag;
}

/** 旗の2色と模様。Stellaris の国旗選択のように、メイン/サブの2色を模様に着色する */
export interface TeamFlag {
  /** 模様に着色するサブカラー。無ければ color を暗くしたもの */
  subColor?: string;
  /** 模様（FLAG_PATTERNS、"solid" が無地）。省略はチームごとの既定の模様 */
  pattern?: string;
}
/** 旗の模様の一覧（Stellaris の背景模様を参考）。server の検証と web の描画が同じものを見る。並びは選ぶ画面の順 */
export const FLAG_PATTERNS = [
  "solid", "split_v", "split_h", "diagonal", "pale", "fess", "cross", "saltire",
  "chevron", "triangle", "quarters", "checker", "stripe", "stripes", "bends", "border",
  "circle", "ring", "canton", "star",
] as const;
export const DEFAULT_TEAM = "work";
/** 最初から入っている例 */
export const DEFAULT_TEAMS: Team[] = [
  { id: DEFAULT_TEAM, name: "実働", color: "#8FB8FF", delegable: true },
  { id: "watch", name: "監察", color: "#B8A1FF", delegable: false },
];
/** プロファイルのチーム。無くなったチームなら既定のチーム */
export function teamOfProfile(p: { team?: string } | undefined, teams: Team[]): Team {
  return teams.find((t) => t.id === (p?.team ?? DEFAULT_TEAM)) ?? teams.find((t) => t.id === DEFAULT_TEAM) ?? DEFAULT_TEAMS[0];
}

/** エージェントを動かす仕組み。Hermes は必須の土台で、Claude Code は任意の追加（1つだけ） */
export type RuntimeKind = "hermes" | "claude-code";
/** Claude Code のエージェントの id（bridge が1つを前提） */
export const CLAUDE_AGENT = "dev";

/** 仕組みごとにできること。画面はこれを見て出し分ける */
export const RUNTIME_CAPS: Record<RuntimeKind, { stop: boolean; credits: boolean; pollMs: number; soulFile: string; titleOwner: string; historyName: string }> = {
  hermes: { stop: false, credits: true, pollMs: 1500, soulFile: "SOUL.md（人格）", titleOwner: "Hermes の題名", historyName: "Hermes の会話の記録" },
  "claude-code": { stop: true, credits: false, pollMs: 2000, soulFile: "CLAUDE.md（指示）", titleOwner: "元の題名", historyName: "会話の記録" },
};
export const runtimeOf = (p: { runtime?: RuntimeKind } | undefined | null): RuntimeKind => p?.runtime ?? "hermes";
/** runtime が分かっていればそれで決める（Hermes に dev という名前のプロファイルがあることもある #28）。分からなければ id で推す */
export const capsOfAgent = (id: string, runtime?: RuntimeKind) => RUNTIME_CAPS[runtime ?? (id === CLAUDE_AGENT ? "claude-code" : "hermes")];

/** id か別名で、プロファイルを探す */
export function findProfile<T extends AgentProfile>(profiles: T[], id: string): T | undefined {
  const k = id.toLowerCase();
  return profiles.find((p) => p.id.toLowerCase() === k || (p.aliases ?? []).some((a) => a.toLowerCase() === k));
}

/**
 * チャットにつながっていないエージェント。カンバンの担当名（例: tsumugi）が、つながっている
 * エージェント（例: dev）の別名なら、同じ人なので未接続には数えない
 */
export function offlineAgents<T extends AgentProfile>(nodes: T[], liveIds: string[]): T[] {
  const live = new Set(liveIds.map((id) => id.toLowerCase()));
  const aliasOfLive = new Set(
    nodes.filter((n) => live.has(n.id.toLowerCase())).flatMap((n) => (n.aliases ?? []).map((a) => a.toLowerCase())),
  );
  return nodes.filter((n) => {
    const id = n.id.toLowerCase();
    return !live.has(id) && !aliasOfLive.has(id);
  });
}

export type AgentState = "running" | "blocked" | "idle";

export interface AgentNode extends AgentProfile {
  state: AgentState;
  running: number;
  blocked: number;
  ready: number;
  hub: boolean;
}

/** レポートのスライド（ストーリー型） */
export type ReportSlide =
  /** カンバンとエージェントの実績をまとめた1枚（最後に出す） */
  | {
      kind: "digest";
      done: number;
      running: number;
      cards: { name: string; agent: string; color: string }[];
      agents: { id: string; name: string; done: number; running: number; color: string }[];
      tasksDone: TaskSummaryItem[];
    }
  | { kind: "memos"; items: { id: number; title: string; project: string | null; excerpt: string; at: number }[] }
  | { kind: "habits"; items: Habit[] }
  | { kind: "waiting"; items: { key: string; agent: string; label: string; title: string }[] }
  | { kind: "tasks"; today: TaskSummaryItem[]; week: TaskSummaryItem[]; doing: TaskSummaryItem[]; error?: string }
  /** AI に任せず自分で持っているタスク（Todo）。埋もれないよう全件出す */
  | { kind: "mine"; items: TaskSummaryItem[] }
  /** 実行の間隔が1日より長いジョブの報告 */
  | { kind: "watch"; items: WatchReport[] }
  | { kind: "routine"; items: WatchReport[]; late: { agent: string; name: string; reason: string }[]; error?: string };

/** ルーティーン */
export interface Habit {
  id: number;
  name: string;
  emoji: string | null;
  doneToday: boolean;
  /** 続いている日数（今日がまだでも、昨日まで続いていれば数える） */
  streak: number;
  total: number;
  /** 直近7日（古い順、最後が今日）にチェックしたか */
  week: boolean[];
}

export type StatsRange = "week" | "month" | "30d";

/** 統計の1日。onTime・late・noDue はその日に完了したタスク（期限内・遅れ・期限なし） */
export interface StatsDay {
  /** YYYY-MM-DD */
  day: string;
  created: number;
  onTime: number;
  late: number;
  noDue: number;
  /** ルーティーンのチェックの数 */
  habits: number;
  memos: number;
}

export interface StatsReport {
  range: StatsRange;
  from: string;
  to: string;
  today: string;
  /** 期間の始めに開いていたタスク（グラフの「全体」の出発点） */
  openAtStart: number;
  /** いま期限切れの開いているタスク */
  overdue: number;
  /** いまのルーティーンの数 */
  habitCount: number;
  days: StatsDay[];
  tags: { name: string; count: number }[];
}

export interface HabitOverview {
  /** YYYY-MM-DD */
  today: string;
  habits: Habit[];
  /** 古い順。草グラフの1マスずつ */
  days: { day: string; count: number }[];
}

/** 定期報告（各プロファイルの cron の出力。監察チームの週1回の報告もこれ）。text は返答の部分だけ */
export interface WatchReport {
  agent: string;
  job: string;
  name: string;
  /** ms */
  at: number;
  ok: boolean;
  text: string;
}

/** レポートに出す issue（チームの、今日・今週・進行中・今週終えた） */
export interface TaskSummaryItem {
  id: string;
  title: string;
  url: string;
  state: string;
  /** YYYY-MM-DD（期限）。終えたものは完了した日 */
  due: string | null;
  overdue?: boolean;
  /** プロジェクト名（「自分のタスク」の枚だけ） */
  project?: string | null;
  /** 最後に動いてからの日数（「自分のタスク」の枚だけ） */
  idleDays?: number;
}

/** 下のメニューの数字 */
export interface NavBadges {
  home: number;
  watching: number;
  system: number;
}

export interface Report {
  /** 対象期間の終わり（ms）と長さ（時間） */
  at: number;
  hours: number;
  slides: ReportSlide[];
}

export interface SearchHit {
  kind: "task" | "card" | "decision" | "report" | "note" | "memo" | "apptask" | "session";
  ref: string;
  title: string;
  snippet: string;
  at: number;
}

/** メモ（TASK-174）。プロジェクトは1つまで、タグはいくつでも */
export interface Memo {
  id: number;
  title: string;
  body: string;
  project: string | null;
  tags: string[];
  /** エイリアス（別名）。検索で引くための呼び名（前の版のデータには無い） */
  aliases?: string[];
  /** 親のメモ（無ければ一番上） */
  parentId: number | null;
  /** 最初に書いた人（app=オーナー） */
  author: string;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  /** ピン留めした時刻（留めていなければ null）。留めたメモは一覧の一番上 */
  pinnedAt?: number | null;
  /** ヘッダー画像のリンク。本文の上と一覧の背景に出す */
  headerImage?: string | null;
  /** 秘密（E2EE）。true のとき body は暗号文（plasmod-e2e:v1:…）で、サーバーは中身を知らない */
  secret?: boolean;
}

export interface MemoSummary {
  id: number;
  title: string;
  excerpt: string;
  project: string | null;
  tags: string[];
  /** エイリアス（別名）。一覧の絞り込みで引くため */
  aliases?: string[];
  parentId: number | null;
  updatedAt: number;
  archived: boolean;
  pinned?: boolean;
  headerImage?: string | null;
  /** 秘密のメモ（excerpt は空） */
  secret?: boolean;
}

export interface MemoList {
  memos: MemoSummary[];
  projects: { name: string; count: number }[];
  tags: { name: string; count: number }[];
}

/** タスク（TASK-173）。見回りが元の ID 付きで登録したもの・オーナーが画面で足したもの */
/**
 * タスクの状態は4つ: BackLog（inbox。ホームにカードが出る）・Todo（todo）・AI-Driven（doing）・Done（done）。前の3つをまとめて Undone と呼ぶ。
 * 「不要」は状態ではなく Done の理由（doneReason）。返事待ち（waiting）はやめた（完了にしておけば、元に新しい動きがあると BackLog に戻る）
 */
export type AppTaskStatus = "inbox" | "todo" | "doing" | "done";
/** Done の理由。null は普通の完了 */
export type AppTaskDoneReason = "unneeded";

export interface AppTask {
  id: number;
  /** 番号（TASK-123）。取り込んだものは元の番号、アプリで作ったものは続きの番号 */
  ref: string | null;
  /** 親タスク（サブタスクのとき） */
  parentId: number | null;
  /** 開いているサブタスクの数（一覧のとき） */
  openChildren?: number;
  /** タグ（メモと共通の名前） */
  tags: string[];
  /** エイリアス（別名）。検索で引くための呼び名（前の版のデータには無い） */
  aliases?: string[];
  title: string;
  body: string;
  kind: InboxKind;
  status: AppTaskStatus;
  doneReason: AppTaskDoneReason | null;
  /** mail / beeper / ops / app（画面で足したもの）など */
  source: string;
  sourceKey: string | null;
  url: string | null;
  /** 「任せる」ときの渡し先（プロファイル） */
  agent: string | null;
  propose: ("kanban" | "task")[];
  project: string | null;
  /** YYYY-MM-DD */
  due: string | null;
  createdBy: string;
  kanbanId: string | null;
  /** 元の最後の動き（新しいメールが来た時刻など） */
  eventAt: number | null;
  decidedAt: number | null;
  /** BackLog（inbox）になった時刻 */
  inboxAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface AppTaskEvent {
  id: number;
  at: number;
  author: string;
  kind: "create" | "update" | "reopen" | "decide" | "kanban" | "done" | "comment" | "ignored";
  text: string;
}

/** タスク同士のつながり（中身の画面用） */
export interface AppTaskLinks {
  parent: AppTask | null;
  children: AppTask[];
  /** このタスクが止めている（先に済ませないと進まない）もの */
  blocks: AppTask[];
  /** このタスクを止めているもの */
  blockedBy: AppTask[];
  related: AppTask[];
}

export interface AppTaskList {
  tasks: AppTask[];
  /** 状態ごとの件数（絞り込み前・プロジェクトと語の絞り込みは反映） */
  counts: Record<AppTaskStatus, number>;
  projects: { name: string; count: number }[];
  /** 滞留（最後に動いてからしきい値の日数を過ぎた開いているタスク）。しきい値と、状態ごとの件数（プロジェクトと語の絞り込みは反映） */
  stale?: { rule: import("./stale").StaleRule; counts: Record<import("./stale").StaleStatus, number> };
}

/** プロジェクト（PJ）。メモとタスクで共通 */
export type ProjectStatus = "active" | "paused" | "done";

export interface Project {
  id: number;
  name: string;
  /** 説明（Markdown） */
  description: string;
  status: ProjectStatus;
  emoji: string | null;
  openTasks: number;
  /** 完了したタスク */
  doneTasks: number;
  /** 期限切れの開いているタスク */
  lateTasks: number;
  nextDue: string | null;
  memos: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectDetail {
  project: Project;
  tasks: AppTask[];
  doneTasks: AppTask[];
  memos: MemoSummary[];
}

export interface ProjectOverview {
  /** urgent は期限切れと3日以内のタスク（サブタスクも）。畳んでいても常に見せる */
  projects: (Project & { tasks: AppTask[]; urgent: AppTask[]; recentMemos: MemoSummary[] })[];
  none: { tasks: AppTask[]; urgent: AppTask[]; recentMemos: MemoSummary[]; openTasks: number; doneTasks: number; memos: number };
}

/** 保存のたびの版 */
export interface MemoEvent {
  id: number;
  at: number;
  author: string;
  kind: "create" | "edit" | "archive" | "restore";
  title: string;
  body: string;
  project: string | null;
  tags: string[];
}

export interface SessionInfo {
  agent: string;
  id: string;
  title: string;
  last: number;
  alive: boolean;
  working: boolean;
  /** 承認待ち（working は false にして出す）。一覧で「承認待ち」とオレンジの点滅にする */
  waiting?: boolean;
  /** Hermes の cron が動いた回（source=cron）。一覧のトグルで省ける */
  cron?: boolean;
  /** Hermes のセッションの始まり（api_server / kanban / cron / telegram など）。返ってこない版では無い */
  source?: string;
  /** ピン留めした時刻。ピンのものは一覧の一番上 */
  pinnedAt?: number;
  /** 題名を付け替えたとき、元の題名（title が付け替えた方） */
  originalTitle?: string;
}

/** チャットに出す写真・ファイル。url はアプリの取り出し口（パス検査は持ち主の側） */
export interface MediaItem {
  name: string;
  url: string;
  kind: "image" | "pdf" | "file";
  size?: number;
}

/** 開発エージェントのスレッドの会話 */
export interface ChatMessage {
  id: string;
  /** owner（オーナー）/ dev（開発エージェントの返事）/ system（bridge の知らせ）/ other */
  author: "owner" | "dev" | "system" | "other";
  via?: string | null;
  content: string;
  attachments: string[];
  /** 取り出せるファイル（bridge の記録に載ったもの）。無ければ attachments の名前だけ出す */
  media?: MediaItem[];
  at: number;
}

/** 上にスクロールして前の会話を読むための目印 */
export interface HistoryCursor {
  /** これより前を読む（開発エージェント: 記録の id、Hermes: メッセージの id） */
  before: string;
  /** Hermes: 新しい方から読み終えた件数 */
  offset?: number;
  /** まだ前がある */
  more: boolean;
  /** 開発エージェント: bridge から読めるのは最新の500件まで。そこで止まった */
  capped?: boolean;
}

/** そのセッションが答えを待っている承認。key は承認カードの key（/api/cards/:key/act に許可・拒否を送る） */
export interface ApprovalPrompt {
  key: string;
  title: string;
  body: string;
}

export type SessionView =
  | { kind: "terminal"; text: string; alive: boolean; working: boolean; approval?: ApprovalPrompt; messages?: ChatMessage[]; chatError?: string; cursor?: HistoryCursor }
  | {
      kind: "chat";
      messages: HermesMessage[];
      alive: boolean;
      working: boolean;
      error?: string;
      cursor?: HistoryCursor;
      approval?: ApprovalPrompt;
      /** ここからは送れないセッション（カンバンなど API 以外で始まったもの。Hermes が受け付けない）。理由の文 */
      sendBlocked?: string;
      /** 作業中に送って、順番待ちになっている発言（古い順）。今のターンが終わると1つずつ送られる */
      queued?: string[];
    };

export type OlderPage = { messages: ChatMessage[] | HermesMessage[]; cursor: HistoryCursor };

/** Hermes の会話の1件。role が "steps" のものは途中経過（道具を使った記録。画面に出る「ウェブを検索中: …」と同じもの） */
export interface HermesMessage {
  role: string;
  text: string;
  media?: MediaItem[];
  steps?: string[];
  /** Hermes の内部通知（role は user だが、本人の発言ではない。非同期の担当処理の結果など） */
  notice?: boolean;
  /** notice の出どころ。"kanban" ならカンバン（担当カードの状態通知）、"cron" なら定期実行の指示、"talk" ならカードから「〇〇と話す」で送った相談の最初の発言 */
  noticeFrom?: "kanban" | "cron" | "talk";
  /** 記録の時刻（ms）。途中経過の最後の時刻で「作業中」を判断する */
  at?: number;
}

export interface DevPr {
  repo: string;
  number: number;
  title: string;
  url: string;
  /** head の commit */
  sha: string;
  author: string;
  draft: boolean;
  updatedAt: number;
  additions: number;
  deletions: number;
  files: number;
  summary: string;
  refs: string[];
  checks: { state: "success" | "failure" | "pending" | "none"; passed: number; failed: number; pending: number };
  previewUrl: string | null;
}

/** マージの承認の依頼（エージェントが頼み、オーナーが画面で承認すると、アプリがマージする） */
export interface MergeRequest {
  id: number;
  repo: string;
  number: number;
  /** 頼んだときの head。これと違う commit はマージしない */
  sha: string;
  by: string;
  note: string;
  status: "pending" | "merged" | "rejected" | "failed";
  createdAt: number;
  decidedAt: number | null;
  result: string;
}

export interface DevSnapshot {
  prs: DevPr[];
  fetchedAt: number;
  error: string | null;
}

export interface ShareInfo {
  id: string;
  title: string;
  text: string;
  url: string;
  files: { name: string; type: string; size: number }[];
  createdAt: number;
}

export interface UsageWindow {
  tokens: number;
  cost: number;
  sessions: number;
}

export type ConnectionState = "ok" | "soon" | "needs" | "off" | "unknown";

/** 接続1つの状況。トークンの値は持たない */
export interface Connection {
  id: string;
  kind: "claude" | "nous" | "mcp";
  name: string;
  profile: string | null;
  state: ConnectionState;
  reason: string | null;
  /** アプリからログインし直せるか */
  canLogin: boolean;
  lastRefreshAt: number | null;
  expiresAt: number | null;
}

export interface ConnectionEvent {
  id: number;
  at: number;
  connId: string;
  name: string;
  fromState: ConnectionState | null;
  toState: ConnectionState;
  reason: string | null;
}

export interface ConnectionsView {
  at: number;
  connections: Connection[];
  events: ConnectionEvent[];
  errors: string[];
}

/** 残高という考えがない接続先（定額のサブスク） */
export const isSubscriptionProvider = (p: string | null | undefined) => !!p && /^(claude-subscription|openai-codex)/.test(p);

/** 1日ぶんの使用量（day は YYYY-MM-DD、VPS の地方時） */
export interface UsageDay {
  day: string;
  tokens: number;
  cost: number;
  /** そのうちサブスクの接続先で動いた分（記録ごとの接続先で判定）。仲介が古いと無い */
  sub_tokens?: number;
  sub_cost?: number;
}

/** Claude のサブスクの枠: 5時間・週（全モデル・Opus・Sonnet など）の使用率と、リセットの時刻（epoch 秒） */
export interface ClaudeLimits {
  windows: { key: string; label: string; percent: number; resets_at: number | null }[];
  /** 追加利用（extra usage）を有効にしているときだけ */
  extra: { used: number | null; limit: number | null; percent: number | null } | null;
  at: number;
}

export interface UsageSnapshot {
  claude:
    | {
        h5: Record<string, number>;
        d7: Record<string, number>;
        messages_h5: number;
        messages_d7: number;
        oldest_h5: number | null;
        /** API 換算の金額（ドル）。bridge に app-usage-cost.patch が当たっていなければ無い */
        cost_h5?: number;
        cost_d7?: number;
        /** 単価が分からず金額に入れなかったモデル */
        unpriced?: string[];
        /** サブスクの枠（/usage と同じ）。つむぎ・レキなど同じアカウントの合計。bridge が古いと無い */
        limits?: ClaudeLimits | { error: string };
        /** 30日の合計と日ごと（グラフ用）。bridge が古いと無い */
        d30?: UsageWindow;
        daily?: UsageDay[];
      }
    | { error: string };
  hermes: Record<string, { h5: UsageWindow; d7: UsageWindow; d30: UsageWindow; models: { model: string; tokens: number; cost: number }[]; daily?: UsageDay[]; provider?: string | null; /** 今の設定のモデル（config.yaml の model.default） */ model?: string | null } | { error: string }>;
  plans: { name: string; usd: number }[];
  monthlyUsd: number;
  at: number;
}

/** Nous のクレジット（仲介の credits）。金額はドル */
export interface NousCredits {
  /** 接続先の名前（省略は Nous）。Venice・OpenRouter などの残高も同じ形で返す */
  label?: string;
  /** 金額の単位（省略はドル）。Venice の DIEM など */
  unit?: string;
  paidAccess: boolean | null;
  reason: string | null;
  plan: string | null;
  /** 月の枠と、枠の残り（Hermes の「You've used $X of your $Y cap」の Y と Y−X） */
  monthly: number | null;
  subscriptionRemaining: number | null;
  purchasedRemaining: number | null;
  totalRemaining: number | null;
  periodEnd: string | null;
  /** 接続先の払い方。credits=月の枠＋買い足し（Nous）、topup=残高だけ（Venice・OpenRouter）、
   *  subscription=使用率の枠（Claude・Codex など）、unknown=どちらも返さない。省略は従来どおり（枠と残りから判断） */
  kind?: AccountKind;
  /** Hermes の接続先の名前（claude-subscription-directsdk-experimental など） */
  provider?: string;
  /** サブスクの枠（使用率とリセット）。Hermes の /usage と同じ出どころ */
  windows?: AccountWindow[];
  /** 接続先が返した補足（Extra usage: off など）。短い行だけ */
  details?: string[];
  /** 残高も枠も返さない接続先（エラーではない） */
  unsupported?: boolean;
  error?: string;
  at: number;
}

export type AccountKind = "credits" | "topup" | "subscription" | "unknown";

export interface AccountWindow {
  label: string;
  /** 使った割合（0〜100）。分からなければ null */
  percent: number | null;
  /** リセットの時刻（ISO）。分からなければ null */
  resetsAt: string | null;
}

export interface ModelEntry {
  key: string;
  name: string;
  current: string;
  /** current: いまのモデルと同じもの */
  choices: { id: string; label: string; note: string; current?: boolean }[];
  /** 考える深さ（effort）。null は既定。切り替えられないものには無い */
  effort?: { current: string | null; choices: string[] };
  error?: string;
}

export interface FsList {
  path: string;
  items: { name: string; dir: boolean; size: number; mtime: number; locked: boolean }[];
}

export interface FsRead {
  path: string;
  size: number;
  binary: boolean;
  truncated?: boolean;
  text: string;
}

export interface TaskBadge {
  id: string;
  title: string;
  url: string;
  state: string;
  /** backlog / unstarted / started / completed / canceled / triage */
  stateType: string;
}

export interface Snapshot {
  board: Board | null;
  boardError: string | null;
  cards: Card[];
  /** 「あとで」で伏せているカード。cards とは別（通知・数字には数えない） */
  snoozed: Card[];
  agents: AgentNode[];
  teams?: Team[];
  bridgeConnected: boolean;
  /** 開発エージェントの bridge を入れているか。入れていなければ未接続の警告を出さない */
  devEnabled?: boolean;
}

/**
 * アプリ自身の通知（APK が受け取る。TASK-250）。path はアプリの中の行き先（#/card/… など）。
 * ボタンは、カードの選択肢（option）か、開く先（path）
 */
export interface AppNotice {
  id: number;
  at: number;
  type: "notice";
  /** card＝BackLog、reply＝エージェントの返事、system＝デプロイ・root など */
  kind: "card" | "reply" | "system";
  /** 同じ key の通知は上書きし、clear で消す（カードの key など） */
  key: string;
  title: string;
  message: string;
  /** 1〜5（5 が一番高い。承認依頼・再通知） */
  priority: number;
  path: string;
  actions: { label: string; option?: string; path?: string }[];
  /** kind が reply のとき、返事をしたエージェントとセッション（画面の返事バブルが、開いているセッションかを見分ける） */
  agent?: string;
  session?: string;
  /** kind が reply のとき、APK のバブル（画面の外に浮かぶ丸）に描くエージェントの名前・頭文字・色・顔の画像の URL */
  agentName?: string;
  initial?: string;
  color?: string;
  avatar?: string;
}

/** 画面（/api/stream の reply イベント）に流す、エージェントの返事 */
export interface ReplyEvent {
  agent: string;
  session: string;
  text: string;
  at: number;
}
export type NoticeEvent = AppNotice | { id: number; at: number; type: "clear"; key: string };

/** 速さの記録: startup_*＝起動の内訳（startupStages）、startup＝起動から操作できるまで、session_new・session_reply＝話しかけてから最初の返事が見えるまで（新しいセッション・続き） */
export type PerfName = "startup" | "startup_entry" | "startup_doc" | "startup_script" | "startup_data" | "startup_retry" | "startup_server" | "startup_net" | "session_new" | "session_reply";
export interface PerfRow {
  name: PerfName;
  via: "apk" | "browser";
  n: number;
  p50: number;
  p90: number;
}

/** Plasmod の名前を Hermes の表示名に写した結果（#36） */
export type NameSyncState = "synced" | "conflict" | "failed";
export interface NameSync {
  state: NameSyncState;
  /** Plasmod が最後に Hermes へ書けた名前 */
  synced?: string;
  /** 競合のとき、Hermes 側にある名前 */
  current?: string;
  error?: string;
  at: number;
}
