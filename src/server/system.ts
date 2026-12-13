// システム（TASK-165・166）: 使用量・モデルの切り替え・VPS のファイル閲覧。
// 開発エージェント側（cc）は plasmod-bridge、Hermes 側（hermes）は仲介を通す。どちらも鍵・.env などは向こう側で拒否する。
import type { AccountKind, AccountWindow, AgentInfo, ClaudeLimits, CronJob, FsList, FsRead, ModelEntry, NousCredits, Schedules, TimerInfo, UsageSnapshot, VpsStatus } from "../shared/types";
import { CLAUDE_AGENT, isSubscriptionProvider } from "../shared/types";
import { sameAccount } from "../shared/accounts";
import type { BridgeClient } from "./bridge";
import { type HostReader, readVps, realHost } from "./vps";
import { SERIES_EVERY_MS, VpsSeries } from "./vps-series";
import type { RawClaude, RawConnections, RawHermes } from "./connections";

export type BrokerCall = (...args: string[]) => Promise<string>;

/** 残高という考えがない接続先（定額のサブスク）。残高を聞いても「?」にしかならないので、残高の表示から外す */
export { isSubscriptionProvider };

/** サブスクの接続先で、許可リストに書かなくても選べるモデル（月額の中なので料金の上限は変わらない） */
export const SUBSCRIPTION_MODELS: Record<string, string[]> = {
  "claude-subscription-directsdk-experimental": ["opus", "sonnet", "haiku"],
};

/** 内部の接続先IDは長いため、Claude サブスクの標準名だけを読みやすくする */
function modelLabel(provider: string | null, model: string): string {
  if (provider === "claude-subscription-directsdk-experimental") {
    const name = ({ opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" } as Record<string, string>)[model];
    return `Claude ${name ?? model}`;
  }
  return `${provider ?? "?"} · ${model}`;
}

/** Hermes の考える深さ（agent.reasoning_effort）。接続先が対応していない深さは Hermes が近いものに丸める */
export const HERMES_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"] as const;

/** systemctl を読み取りだけで呼ぶ（list-timers・show）。テストでは差し替える */
export type SystemctlCall = (...args: string[]) => Promise<string>;

const systemctl: SystemctlCall = async (...args) => {
  const p = Bun.spawn(["systemctl", "--no-pager", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(err.trim().slice(-300) || `systemctl ${args[0]} failed (${code})`);
  return out;
};

/** OS 標準のタイマー。画面では畳んでおく */
const OS_TIMER = /^(apt-|dpkg-|man-db|logrotate|e2scrub|fstrim|motd-news|update-notifier|ua-timer|systemd-|sysstat-|snapd|fwupd|phpsessionclean|certbot)/;

/** systemctl show の出力（空行区切りの Key=Value の塊）を読む */
function parseShow(text: string): Record<string, string>[] {
  return text
    .split(/\n\s*\n/)
    .map((block) => {
      // TimersMonotonic などは同じ名前の行が複数出るので、つないでおく
      const o: Record<string, string> = {};
      for (const l of block.split("\n")) {
        const i = l.indexOf("=");
        if (i <= 0) continue;
        const k = l.slice(0, i);
        o[k] = o[k] ? `${o[k]} ${l.slice(i + 1)}` : l.slice(i + 1);
      }
      return o;
    })
    .filter((o) => o.Id);
}

/** TimersCalendar={ OnCalendar=*-*-* 03:00:00 ; next_elapse=... } から OnCalendar=... の所だけ */
function timerSchedule(o: Record<string, string>): string {
  const parts = [o.TimersCalendar, o.TimersMonotonic]
    .flatMap((v) => (v ?? "").match(/\{\s*([^;}]+)/g) ?? [])
    .map((m) => m.replace(/^\{\s*/, "").replace(/USec=/, "Sec=").trim())
    .filter(Boolean);
  return parts.join(" / ");
}

const usec = (v: unknown) => (typeof v === "number" && v > 0 ? Math.round(v / 1000) : null);

export interface PlanCost {
  name: string;
  usd: number;
}

export class SystemService {
  private usageCache: { at: number; value: UsageSnapshot } | null = null;
  private creditsCache: { at: number; value: NousCredits } | null = null;

  constructor(
    private bridge: BridgeClient | null,
    private broker: BrokerCall | null,
    private plans: PlanCost[],
    private names: (id: string) => string,
    private systemctlCall: SystemctlCall | null = systemctl,
    private host: HostReader = realHost,
  ) {}

  private series: VpsSeries | null = null;
  /** Claude Code の bridge を入れているか。入れていなければ dev は Hermes のプロファイルとして扱う（#28） */
  claudeEnabled: () => boolean = () => true;

  /** グラフ用の記録を始める（本番の起動時に1回）。メモリに持つだけ */
  startSeries() {
    if (this.series) return;
    this.series = new VpsSeries(this.host);
    this.series.sample();
    setInterval(() => this.series?.sample(), SERIES_EVERY_MS).unref?.();
  }

  vpsSeries() {
    return this.series?.all() ?? [];
  }

  /** 設定の「VPS」。読むだけ */
  vps(): Promise<VpsStatus> {
    return readVps(this.host, this.systemctlCall);
  }

  async usage(force = false): Promise<UsageSnapshot> {
    if (!force && this.usageCache && Date.now() - this.usageCache.at < 60_000) return this.usageCache.value;
    const [claude, hermes] = await Promise.all([
      this.bridge
        ? this.bridge.request({ type: "usage" }).then((r) => r.usage as UsageSnapshot["claude"], (e) => ({ error: String(e.message ?? e) }))
        : Promise.resolve({ error: "plasmod-bridge が設定されていない" }),
      this.broker
        ? this.broker("usage").then((s) => JSON.parse(s) as UsageSnapshot["hermes"], (e) => ({ _error: { error: String(e.message ?? e) } }))
        : Promise.resolve({}),
    ]);
    // bridge（cc）の Claude のログインが切れていても、Hermes 側のログインで枠が取れればそちらを出す（同じアカウントの枠）
    if (!("error" in claude) && (!claude.limits || "error" in claude.limits)) {
      const h = await this.hermesClaudeLimits(force);
      if (!("error" in h)) claude.limits = h;
    }
    const value: UsageSnapshot = { claude, hermes, plans: this.plans, monthlyUsd: this.plans.reduce((a, p) => a + p.usd, 0), at: Date.now() };
    this.usageCache = { at: Date.now(), value };
    return value;
  }

  private hermesLimitsCache: { at: number; value: ClaudeLimits | { error: string } } | null = null;

  /** hermes ユーザーの Claude のログインで聞いた枠（仲介の claude-limits。仲介にも5分のキャッシュがある）。取れなければ { error } */
  async hermesClaudeLimits(force = false): Promise<ClaudeLimits | { error: string }> {
    if (!force && this.hermesLimitsCache && Date.now() - this.hermesLimitsCache.at < 60_000) return this.hermesLimitsCache.value;
    let value: ClaudeLimits | { error: string };
    if (!this.broker) value = { error: "仲介が設定されていない" };
    else {
      try {
        const r = JSON.parse(await this.broker("claude-limits")) as Partial<ClaudeLimits> & { error?: unknown };
        if (typeof r?.error === "string") value = { error: r.error };
        else if (Array.isArray(r?.windows)) value = { windows: r.windows, extra: r.extra ?? null, at: typeof r.at === "number" ? r.at : 0 };
        else value = { error: "仲介が古く、枠の情報を返していない" };
      } catch (e) {
        value = { error: String(e instanceof Error ? e.message : e).slice(0, 200) };
      }
    }
    this.hermesLimitsCache = { at: Date.now(), value };
    return value;
  }

  /** Claude のサブスクの枠（5時間・週・追加利用の月の上限）。取れなければ { error }。
   *  prefer: 開発エージェント（cc の Claude Code）は bridge、Claude のサブスクで動く Hermes のプロファイルは仲介（hermes ユーザーのログイン）を先に聞き、
   *  取れなければもう片方を聞く。どちらも同じアカウントの枠なので、片方のログインが切れていても数字は同じものが出る */
  async claudeLimits(force = false, prefer: "bridge" | "hermes" = "bridge"): Promise<ClaudeLimits | { error: string }> {
    const fromBridge = async (): Promise<ClaudeLimits | { error: string }> => {
      const u = await this.usage(force);
      if ("error" in u.claude) return { error: u.claude.error };
      return u.claude.limits ?? { error: "bridge が古く、枠の情報を返していない" };
    };
    const fromHermes = () => this.hermesClaudeLimits(force);
    const [a, b] = prefer === "hermes" ? [fromHermes, fromBridge] : [fromBridge, fromHermes];
    const first = await a();
    if (!("error" in first)) return first;
    const second = await b();
    return "error" in second ? first : second;
  }

  /** Nous のクレジット。仲介が Hermes の中でアカウントの情報を読む（Nous に問い合わせるので5分はキャッシュ） */
  /** 接続の状況の元（読むだけ）。片方が取れなくても、もう片方は返す */
  async connectionsRaw(): Promise<RawConnections> {
    const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
    const [hermes, claude] = await Promise.all([
      this.broker
        ? this.broker("connections").then((s) => JSON.parse(s) as RawHermes, (e) => ({ error: msg(e) }))
        : Promise.resolve({ error: "仲介が設定されていない" }),
      this.bridge
        ? this.bridge.request({ type: "auth_status" }).then((r) => r.claude as RawClaude, (e) => ({ error: msg(e) }))
        : Promise.resolve({ available: false } as RawClaude),
    ]);
    return { hermes, claude };
  }

  async credits(force = false): Promise<NousCredits> {
    if (!force && this.creditsCache && Date.now() - this.creditsCache.at < 300_000) return this.creditsCache.value;
    const empty: NousCredits = { paidAccess: null, reason: null, plan: null, monthly: null, subscriptionRemaining: null, purchasedRemaining: null, totalRemaining: null, periodEnd: null, at: Date.now() };
    let value: NousCredits;
    if (!this.broker) value = { ...empty, error: "仲介が設定されていない" };
    else {
      try {
        const r = JSON.parse(await this.broker("credits")) as Record<string, unknown>;
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
        const str = (v: unknown) => (typeof v === "string" && v ? v : null);
        value = {
          ...empty,
          kind: "credits",
          provider: "nous",
          paidAccess: typeof r.paid_access === "boolean" ? r.paid_access : null,
          reason: str(r.reason),
          plan: str(r.plan),
          monthly: num(r.monthly),
          subscriptionRemaining: num(r.subscription_remaining),
          purchasedRemaining: num(r.purchased_remaining),
          totalRemaining: num(r.total_remaining),
          periodEnd: str(r.period_end),
          ...(r.logged_in === false ? { error: "Hermes が Nous にログインしていない" } : str(r.error) ? { error: String(r.error) } : {}),
        };
      } catch (e) {
        value = { ...empty, error: e instanceof Error ? e.message : String(e) };
      }
    }
    // 取れなかったとき、有料が止まっていると出たときは長く覚えない（1分で取り直す。回復後に古い「止まっている」が残らないように）
    this.creditsCache = { at: value.error || value.paidAccess === false ? Date.now() - 240_000 : Date.now(), value };
    return value;
  }

  private balanceCache = new Map<string, { at: number; value: NousCredits }>();

  /** Nous 以外（Venice・OpenRouter など）を使うプロファイルの残高。NousCredits と同じ形にそろえる（総額が分かるときだけ枠として出す） */
  async balance(profile: string, force = false): Promise<NousCredits> {
    const hit = this.balanceCache.get(profile);
    if (!force && hit && Date.now() - hit.at < 300_000) return hit.value;
    const empty: NousCredits = { paidAccess: null, reason: null, plan: null, monthly: null, subscriptionRemaining: null, purchasedRemaining: null, totalRemaining: null, periodEnd: null, at: Date.now() };
    let value: NousCredits;
    try {
      if (!this.broker) throw new Error("仲介が設定されていない");
      const r = JSON.parse(await this.broker("balance", profile)) as Record<string, unknown>;
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      const total = num(r.total);
      const remaining = num(r.remaining);
      const str = (v: unknown, max = 160) => (typeof v === "string" && v ? v.slice(0, max) : null);
      const kinds: AccountKind[] = ["credits", "topup", "subscription", "unknown"];
      const kind = kinds.find((k) => k === r.kind);
      const windows: AccountWindow[] = (Array.isArray(r.windows) ? r.windows : [])
        .filter((w): w is Record<string, unknown> => !!w && typeof w === "object")
        .map((w) => ({ label: str(w.label, 40) ?? "", percent: num(w.percent), resetsAt: str(w.resets_at, 40) }));
      const details = (Array.isArray(r.details) ? r.details : []).map((d) => str(d, 120)).filter((d): d is string => !!d).slice(0, 4);
      value = {
        ...empty,
        label: typeof r.label === "string" && r.label ? r.label : "API",
        ...(typeof r.unit === "string" && r.unit !== "USD" ? { unit: r.unit } : {}),
        ...(kind ? { kind } : {}),
        ...(str(r.provider, 80) ? { provider: str(r.provider, 80)! } : {}),
        ...(windows.length ? { windows } : {}),
        ...(details.length ? { details } : {}),
        ...(r.unsupported === true ? { unsupported: true } : {}),
        plan: str(r.plan, 60),
        monthly: total,
        subscriptionRemaining: total !== null ? remaining : null,
        totalRemaining: remaining,
        ...(typeof r.error === "string" && r.error ? { error: r.error } : {}),
      };
    } catch (e) {
      value = { ...empty, error: e instanceof Error ? e.message : String(e) };
    }
    this.balanceCache.set(profile, { at: value.error ? Date.now() - 240_000 : Date.now(), value });
    return value;
  }

  /** 設定の System 画面用: Nous 以外を使っているプロファイルごとの残高（同じ接続先はまとめる） */
  async balances(): Promise<{ profiles: string[]; credits: NousCredits }[]> {
    if (!this.broker) return [];
    let models: Record<string, { current?: { provider?: string | null } }>;
    try {
      models = JSON.parse(await this.broker("models"));
    } catch {
      return [];
    }
    // サブスクも含めて全部聞く（枠の取り方は broker → Hermes が接続先ごとに持っている。ここでは接続先の名前で決め打ちしない）。
    // Nous は同じアカウントを credits で1つにまとめて出すので除く
    const names = Object.entries(models).filter(([, v]) => v.current?.provider && v.current.provider !== "nous").map(([k]) => k);
    const rows = await Promise.all(names.map(async (n) => ({ n, c: await this.balance(n) })));
    const out: { profiles: string[]; credits: NousCredits }[] = [];
    for (const { n, c } of rows) {
      const same = out.find((o) => sameAccount(o.credits, c));
      if (same) same.profiles.push(n);
      else out.push({ profiles: [n], credits: c });
    }
    return out;
  }

  /** Hermes のプロファイルがいま使っている provider。分からなければ null（その場合は Nous のバーを出す側に倒さない） */
  async providerOf(profile: string): Promise<string | null> {
    if (!this.broker) return null;
    try {
      const r = JSON.parse(await this.broker("models")) as Record<string, { current?: { provider?: string | null } }>;
      return r[profile]?.current?.provider ?? null;
    } catch {
      return null;
    }
  }

  async models(): Promise<ModelEntry[]> {
    const out: ModelEntry[] = [];
    const claude = !!this.bridge && this.claudeEnabled();
    if (this.bridge && claude) {
      try {
        const r = await this.bridge.request({ type: "get_models" });
        const cur = r.models as Record<string, string | null>;
        const choices = (r.choices as string[]) ?? [];
        const label = (m: string) => `claude · ${m}`;
        // bridge が古いと effort を返さない。そのときは深さの切り替えを出さない
        const efforts = r.efforts as Record<string, string | null> | undefined;
        const effortChoices = (r.effort_choices as string[] | undefined) ?? [];
        const effort = (t: string) => (efforts && effortChoices.length ? { effort: { current: efforts[t] ?? null, choices: effortChoices } } : {});
        out.push(
          { key: "dev:chat", name: `${this.names(CLAUDE_AGENT)}（会話）`, current: label(cur.chat ?? "既定"), choices: choices.map((c) => ({ id: c, label: label(c), note: "Claude サブスク", current: c === cur.chat })), ...effort("chat") },
          { key: "dev:worker", name: `${this.names(CLAUDE_AGENT)}（カンバン）`, current: label(cur.worker ?? "sonnet"), choices: choices.map((c) => ({ id: c, label: label(c), note: c === "opus" ? "枠を多く使う" : "Claude サブスク", current: c === (cur.worker ?? "sonnet") })), ...effort("worker") },
        );
      } catch (e) {
        out.push({ key: "dev:chat", name: this.names(CLAUDE_AGENT), current: "?", choices: [], error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (this.broker) {
      try {
        const r = JSON.parse(await this.broker("models")) as Record<string, { current: { provider: string | null; model: string | null }; choices: { provider: string; model: string; label?: string; note?: string; sources?: string[] }[]; effort?: string | null }>;
        for (const [profile, v] of Object.entries(r)) {
          if (claude && profile === CLAUDE_AGENT) continue;
          const choices = v.choices.map((c, i) => ({ id: String(i), label: c.label ?? modelLabel(c.provider, c.model), note: [c.note, c.sources?.length ? `登録元：${[...new Set(c.sources.map((s) => s === "追加候補" ? "手動で登録" : s))].join("・")}` : ""].filter(Boolean).join(" ｜ "), current: c.model === v.current.model && (c.provider ?? null) === v.current.provider }));
          // サブスク（directsdk など）は許可リストに無くても、同じ接続先のモデルを選べるようにする（料金は月額のまま）
          if (!("extras" in v) && v.current.provider && SUBSCRIPTION_MODELS[v.current.provider]) {
            for (const m of SUBSCRIPTION_MODELS[v.current.provider]) {
              if (v.choices.some((c) => c.provider === v.current.provider && c.model === m)) continue;
              choices.push({ id: `sub:${m}`, label: modelLabel(v.current.provider, m), note: "サブスク", current: m === v.current.model });
            }
          }
          out.push({
            key: `hermes:${profile}`,
            name: this.names(profile),
            current: v.current.model ? modelLabel(v.current.provider, v.current.model) : "?",
            choices,
            // 古い仲介は effort を返さない（キーが無い）。そのときは出さない
            ...("effort" in v ? { effort: { current: v.effort ?? null, choices: [...HERMES_EFFORTS] } } : {}),
          });
        }
      } catch (e) {
        out.push({ key: "hermes:?", name: "Hermes", current: "?", choices: [], error: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }

  /** エージェントごとの人格・スキル・設定ファイル。読むだけ */
  async agents(): Promise<AgentInfo[]> {
    const out: AgentInfo[] = [];
    const claude = !!this.bridge && this.claudeEnabled();
    if (this.bridge && claude) {
      const base: AgentInfo = { id: CLAUDE_AGENT, kind: "claude-code", model: "?", soul: null, files: [{ label: "CLAUDE.md", root: "work", path: "CLAUDE.md" }], skills: [] };
      try {
        const [m, f] = await Promise.all([this.bridge.request({ type: "get_models" }), this.bridge.request({ type: "fs_read", path: "CLAUDE.md" })]);
        const cur = m.models as Record<string, string | null>;
        out.push({ ...base, model: `claude · 会話 ${cur.chat ?? "既定"} / カンバン ${cur.worker ?? "sonnet"}`, soul: String((f as unknown as FsRead).text ?? "").slice(0, 16384) });
      } catch (e) {
        out.push({ ...base, error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (this.broker) {
      try {
        const r = JSON.parse(await this.broker("agents")) as {
          id: string;
          model: { provider: string | null; model: string | null };
          soul: string | null;
          files: Record<string, string>;
          skills: { name: string; description: string; category: string; path: string }[];
        }[];
        const LABEL: Record<string, string> = { soul: "SOUL.md（人格）", config: "config.yaml（設定）", memory: "MEMORY.md（記憶）", user: "USER.md（オーナーについて）" };
        for (const a of r) {
          // Claude Code と同じ id の Hermes プロファイルは、Claude Code を入れているときは出さない（id で結び付けるので取り違える）
          if (claude && a.id === CLAUDE_AGENT) continue;
          out.push({
            id: a.id,
            kind: "hermes",
            model: a.model.model ? modelLabel(a.model.provider, a.model.model) : "?",
            soul: a.soul,
            files: Object.entries(a.files).map(([k, path]) => ({ label: LABEL[k] ?? k, root: "hermes" as const, path })),
            skills: a.skills.map((x) => ({ ...x, root: "hermes" as const })),
          });
        }
      } catch (e) {
        out.push({ id: "hermes", kind: "hermes", model: "?", soul: null, files: [], skills: [], error: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  }

  /** 定期実行: Hermes の cron（仲介）と VPS の systemd タイマー。どちらも読むだけ */
  async schedules(): Promise<Schedules> {
    const errors: Schedules["errors"] = [];
    const [hermes, timers] = await Promise.all([
      (async (): Promise<CronJob[]> => {
        if (!this.broker) return [];
        try {
          const r = JSON.parse(await this.broker("cron")) as Record<string, Omit<CronJob, "profile">[] | { error: string }>;
          const out: CronJob[] = [];
          for (const [profile, v] of Object.entries(r)) {
            if (Array.isArray(v)) out.push(...v.map((j) => ({ ...j, profile })));
            else errors.push({ source: this.names(profile), error: v.error });
          }
          return out;
        } catch (e) {
          errors.push({ source: "Hermes", error: e instanceof Error ? e.message : String(e) });
          return [];
        }
      })(),
      (async (): Promise<TimerInfo[]> => {
        if (!this.systemctlCall) return [];
        try {
          const list = JSON.parse(await this.systemctlCall("list-timers", "--all", "--output=json")) as { unit: string; activates: string | null; next: number | null; last: number | null }[];
          if (!list.length) return [];
          const units = list.map((t) => t.unit);
          const services = list.map((t) => t.activates).filter((u): u is string => !!u);
          const [tShow, sShow] = await Promise.all([
            this.systemctlCall("show", "-p", "Id,Description,TimersCalendar,TimersMonotonic", "--", ...units).then(parseShow),
            services.length ? this.systemctlCall("show", "-p", "Id,Description,Result", "--", ...services).then(parseShow) : Promise.resolve([]),
          ]);
          const byId = (rows: Record<string, string>[]) => new Map(rows.map((r) => [r.Id, r]));
          const ti = byId(tShow);
          const si = byId(sShow);
          return list.map((t) => {
            const tm = ti.get(t.unit) ?? {};
            const sv = (t.activates && si.get(t.activates)) || {};
            return {
              unit: t.unit,
              activates: t.activates ?? "",
              description: sv.Description || tm.Description || "",
              schedule: timerSchedule(tm),
              next: usec(t.next),
              last: usec(t.last),
              result: sv.Result || null,
              os: OS_TIMER.test(t.unit),
            };
          });
        } catch (e) {
          errors.push({ source: "systemd", error: e instanceof Error ? e.message : String(e) });
          return [];
        }
      })(),
    ]);
    return { hermes, timers, errors, at: Date.now() };
  }

  /** root で編集する追加候補だけ。config 由来の候補を /etc に書き戻さない */
  async modelAllowlist(): Promise<{ models: Record<string, { provider: string; model: string; label?: string; note?: string }[]>; current: Record<string, { provider: string | null; model: string | null }>; error?: string }> {
    if (!this.broker) return { models: {}, current: {}, error: "仲介が設定されていない" };
    try {
      const r = JSON.parse(await this.broker("models")) as Record<string, { current: { provider: string | null; model: string | null }; choices: { provider: string; model: string; label?: string; note?: string }[]; extras?: { provider: string; model: string; label?: string; note?: string }[] }>;
      const models: Record<string, { provider: string; model: string; label?: string; note?: string }[]> = {};
      const current: Record<string, { provider: string | null; model: string | null }> = {};
      for (const [k, v] of Object.entries(r)) {
        // 古い broker の choices は /etc のみ。新旧どちらでも編集範囲を保つ
        models[k] = v.extras ?? v.choices ?? [];
        current[k] = v.current;
      }
      return { models, current };
    } catch (e) {
      return { models: {}, current: {}, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** key は models() の key、choice は choices の id */
  async setModel(key: string, choice: string): Promise<void> {
    const [kind, target] = key.split(":");
    if (kind === "dev" && (target === "chat" || target === "worker")) {
      if (!this.bridge) throw new Error("plasmod-bridge が設定されていない");
      await this.bridge.request({ type: "set_model", target, model: choice });
      return;
    }
    if (kind === "hermes" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(target ?? "") && /^\d{1,3}$/.test(choice)) {
      if (!this.broker) throw new Error("仲介が設定されていない");
      await this.broker("set-model", target, choice);
      return;
    }
    // サブスクの接続先の中でのモデル替え（opus ⇔ sonnet など）。接続先は変えない
    if (kind === "hermes" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(target ?? "") && choice.startsWith("sub:")) {
      if (!this.broker) throw new Error("仲介が設定されていない");
      const provider = await this.providerOf(target);
      const model = choice.slice(4);
      if (!provider || !SUBSCRIPTION_MODELS[provider]?.includes(model)) throw new Error("切り替えられないモデル");
      await this.broker("set-sub-model", target, model);
      return;
    }
    throw new Error("切り替えられないモデル");
  }

  /** 考える深さ。dev は bridge（claude --effort）、Hermes は仲介（agent.reasoning_effort）。空は既定に戻す（dev だけ） */
  async setEffort(key: string, level: string): Promise<void> {
    const [kind, target] = key.split(":");
    if (kind === "dev" && (target === "chat" || target === "worker")) {
      if (!this.bridge) throw new Error("plasmod-bridge が設定されていない");
      await this.bridge.request({ type: "set_effort", target, effort: level });
      return;
    }
    if (kind === "hermes" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(target ?? "") && (HERMES_EFFORTS as readonly string[]).includes(level)) {
      if (!this.broker) throw new Error("仲介が設定されていない");
      await this.broker("set-effort", target, level);
      return;
    }
    throw new Error("変えられない深さ");
  }

  async fsList(root: string, path: string): Promise<FsList> {
    if (root === "work") {
      if (!this.bridge) throw new Error("plasmod-bridge が設定されていない");
      return (await this.bridge.request({ type: "fs_list", path })) as unknown as FsList;
    }
    if (root === "hermes") {
      if (!this.broker) throw new Error("仲介が設定されていない");
      return JSON.parse(await this.broker("fs-list", path)) as FsList;
    }
    throw new Error("知らない場所");
  }

  async fsRead(root: string, path: string): Promise<FsRead> {
    if (root === "work") {
      if (!this.bridge) throw new Error("plasmod-bridge が設定されていない");
      return (await this.bridge.request({ type: "fs_read", path })) as unknown as FsRead;
    }
    if (root === "hermes") {
      if (!this.broker) throw new Error("仲介が設定されていない");
      return JSON.parse(await this.broker("fs-read", path)) as FsRead;
    }
    throw new Error("知らない場所");
  }
}

export function parsePlans(raw: string): PlanCost[] {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v.filter((p) => p && typeof p.name === "string" && typeof p.usd === "number") : [];
  } catch {
    return [];
  }
}
