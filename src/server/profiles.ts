// エージェントの一覧（v2.0 H3）。設定（PLASMOD_PROFILES）に無くても、Hermes のプロファイルから自動で見つける。
// 名前・色・顔・隠すは、アプリの設定画面で変えられる（データベースに保存）。
import type { Database } from "bun:sqlite";
import { type AgentProfile, CLAUDE_AGENT, type NameSync } from "../shared/types";

export interface ProfileOverride {
  id: string;
  name?: string;
  color?: string;
  avatar?: string | null;
  /** 着せ替え: 持っている顔の画像（古い順）。avatar はこの中の1枚か、null（頭文字の丸） */
  avatars?: string[];
  hidden?: boolean;
  /** 検索に出さない（このエージェントの会話を全文検索の索引に入れず、結果にも出さない） */
  noSearch?: boolean;
  /** チームの id */
  team?: string;
  /** 空にすると役割なし */
  role?: string;
}

/** 着せ替えで持てる顔の画像の枚数。超えたら、今の顔以外の古いものから外す */
export const WARDROBE_MAX = 12;

/** 持っている顔の一覧。着せ替えより前に保存した顔（avatar だけ）も1枚として数える */
export function wardrobeOf(o: Pick<ProfileOverride, "avatar" | "avatars"> | undefined): string[] {
  const list = (o?.avatars ?? []).filter((x) => typeof x === "string" && x);
  if (o?.avatar && !list.includes(o.avatar)) list.unshift(o.avatar);
  return [...new Set(list)];
}

/** 顔を1枚足して、それに着替える */
export function wardrobeAdd(o: Pick<ProfileOverride, "avatar" | "avatars"> | undefined, url: string): { avatar: string; avatars: string[] } {
  const list = [...wardrobeOf(o).filter((x) => x !== url), url];
  while (list.length > WARDROBE_MAX) list.splice(list.findIndex((x) => x !== url), 1);
  return { avatar: url, avatars: list };
}

/** 顔を1枚外す。今の顔を外したら頭文字の丸に戻す */
export function wardrobeRemove(o: Pick<ProfileOverride, "avatar" | "avatars"> | undefined, url: string): { avatar: string | null; avatars: string[] } {
  return { avatar: o?.avatar && o.avatar !== url ? o.avatar : null, avatars: wardrobeOf(o).filter((x) => x !== url) };
}

export type ManagedProfile = AgentProfile & { /** 着せ替えで持っている顔（設定画面だけで使う） */ avatars?: string[]; hidden?: boolean; noSearch?: boolean; /** 名前を Hermes に写した結果（Hermes のエージェントだけ） */ nameSync?: NameSync; /** 役割を Hermes のプロファイルの説明に写した結果 */ roleSync?: NameSync };

const COLORS = ["#8FB8FF", "#E8A27C", "#7FD8C6", "#F2C98A", "#C7A6F2", "#F29CB7", "#9BD57F"];

/** 見つけたプロファイルの見た目。同じ id なら毎回同じ色 */
export function generatedProfile(id: string): AgentProfile {
  const n = [...id].reduce((a, c) => a + c.codePointAt(0)!, 0);
  const name = id === "default" ? "アシスタント" : id;
  return { id, name, initial: [...name][0]?.toUpperCase() ?? "?", color: COLORS[n % COLORS.length] };
}

/** 並び（設定画面で並べ替えた id の順）。並びに無いものは元の順のまま後ろに置く */
export function orderProfiles<T extends { id: string }>(list: T[], order: string[]): T[] {
  if (!order.length) return list;
  const rank = new Map(order.map((id, i) => [id, i]));
  return list
    .map((p, i) => ({ p, i, r: rank.get(p.id) ?? order.length }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .map((x) => x.p);
}

export function mergeProfiles(base: AgentProfile[], discovered: string[], overrides: ProfileOverride[], hasDev: boolean, order: string[] = []): ManagedProfile[] {
  // bridge が無ければ Claude Code の dev は出さない。そのとき Hermes に dev があれば、Hermes のエージェントとして見つける（#28）
  const kept = base.filter((p) => p.id !== CLAUDE_AGENT || hasDev);
  const seen = new Set(kept.map((p) => p.id));
  const all: AgentProfile[] = [...kept, ...discovered.filter((id) => !seen.has(id)).map(generatedProfile)];
  const by = new Map(overrides.map((o) => [o.id, o]));
  return orderProfiles(all, order)
    .map((p) => {
      const o = by.get(p.id);
      if (!o) return p;
      const name = o.name?.trim() || p.name;
      const merged: ManagedProfile = { ...p, name, initial: o.name?.trim() ? ([...name][0] ?? "?") : p.initial, color: o.color ?? p.color, hidden: !!o.hidden, noSearch: !!o.noSearch };
      if (o.avatar !== undefined) merged.avatar = o.avatar ?? undefined;
      // 設定ファイルで決めた顔（上書きが無いとき）も、持っている1枚に数える
      const worn = wardrobeOf({ avatar: merged.avatar, avatars: o.avatars });
      if (worn.length) merged.avatars = worn;
      if (o.team !== undefined) merged.team = o.team;
      if (o.role !== undefined) merged.role = o.role || undefined;
      return merged;
    });
}

export interface RefreshResult {
  /** 今回あらたに見つかったエージェントの id */
  added: string[];
}

export class ProfileRegistry {
  private discovered: string[] = [];
  private base: AgentProfile[];
  private settings: AppSettings;

  /** target は config.profiles。画面や通知が同じ配列を見ているので、中身を入れ替える */
  constructor(
    private db: Database,
    private target: AgentProfile[],
    private hasDev: () => boolean,
  ) {
    this.base = [...target];
    db.exec("CREATE TABLE IF NOT EXISTS agent_overrides (id TEXT PRIMARY KEY, json TEXT NOT NULL)");
    this.settings = new AppSettings(db);
    this.apply();
  }

  private overrides(): ProfileOverride[] {
    const rows = this.db.query("SELECT id, json FROM agent_overrides").all() as { id: string; json: string }[];
    return rows.map((r) => ({ ...(JSON.parse(r.json) as object), id: r.id }));
  }

  /** 設定画面で並べ替えた順（id の配列） */
  order(): string[] {
    try {
      const v = JSON.parse(this.settings.get("agent_order") ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  /** 並びを保存する。知らない id・重複は落とし、渡されなかったエージェントは今の順で後ろに足す */
  setOrder(ids: string[]) {
    const known = this.all().map((p) => p.id);
    const picked = [...new Set(ids)].filter((id) => known.includes(id));
    const next = [...picked, ...known.filter((id) => !picked.includes(id))];
    this.settings.set("agent_order", JSON.stringify(next));
    this.apply();
  }

  /** 設定画面用: 隠したものも含む */
  all(): ManagedProfile[] {
    return mergeProfiles(this.base, this.discovered, this.overrides(), this.hasDev(), this.order());
  }

  /** 検索に出さない設定のエージェント（隠しているものも含む） */
  searchExcluded(): Set<string> {
    return new Set(this.all().filter((p) => p.noSearch).map((p) => p.id));
  }

  apply() {
    // 着せ替えの一覧は設定画面だけで使うので、画面・通知に配る一覧には載せない
    this.target.splice(0, this.target.length, ...this.all().filter((p) => !p.hidden).map(({ avatars: _, ...p }) => p));
  }

  private refresher: (() => Promise<void>) | null = null;
  private inflight: Promise<RefreshResult> | null = null;

  setRefresher(fn: () => Promise<void>) {
    this.refresher = fn;
  }

  /** Hermes のプロファイルを読み直す。同時に走るのは1回だけ（重なった呼び出しは同じ結果を待つ）。失敗したら例外で、一覧は変わらない */
  refresh(): Promise<RefreshResult> {
    if (!this.refresher) return Promise.reject(new Error("Hermes の仲介につながっていない"));
    const fn = this.refresher;
    this.inflight ??= (async () => {
      const before = new Set(this.all().map((p) => p.id));
      await fn();
      return { added: this.all().filter((p) => !before.has(p.id)).map((p) => p.id) };
    })().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  setDiscovered(ids: string[]) {
    this.discovered = ids;
    this.apply();
  }

  /** 着せ替えの今の状態（今の顔と、持っている顔）。設定ファイルで決めた顔も含む */
  wardrobe(id: string): { avatar: string | null; avatars: string[] } {
    const p = this.all().find((x) => x.id === id);
    return { avatar: p?.avatar ?? null, avatars: p?.avatars ?? [] };
  }

  setOverride(id: string, patch: Omit<ProfileOverride, "id">) {
    if (!this.all().some((p) => p.id === id)) throw new Error("このエージェントは無い");
    const cur = this.overrides().find((o) => o.id === id) ?? { id };
    const next = { ...cur, ...patch };
    this.db.query("INSERT INTO agent_overrides (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json").run(id, JSON.stringify(next));
    this.apply();
  }
}

/** アプリの設定（持ち主の呼び名など）。無ければ env の値を使う */
export class AppSettings {
  constructor(private db: Database) {
    db.exec("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  get(key: string): string | null {
    return (this.db.query("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | null)?.value ?? null;
  }

  set(key: string, value: string) {
    this.db.query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
}
