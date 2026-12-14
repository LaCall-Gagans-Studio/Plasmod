// メモ（TASK-174）: Markdown の本文に、プロジェクト（1つ）とタグ（いくつでも）を付ける。
// 消さずにアーカイブする。保存のたびに版を memo_events に残す（後で AI が書いても誰が何を変えたか追える）。
import type { Database } from "bun:sqlite";
import type { Memo, MemoEvent, MemoList, MemoSummary } from "../shared/types";
import { SearchIndex } from "./search";
import { memoIdOf } from "../shared/memo-ref";
import { TAG_SEP } from "../shared/tag-path";
import { isEnvelope, parseKeyring } from "../shared/memo-crypto";
import { normalizeAliases, parseAliases } from "../shared/aliases";

// secretBody: 暗号文の上限（本文 10 万字を UTF-8 の 3 バイト/字で暗号化し base64 にした分）。暗号文は切り詰めると壊れるので、超えたら断る
export const MEMO_LIMITS = { title: 200, body: 100_000, secretBody: 450_000, project: 60, tag: 80, tags: 20, image: 2000 } as const;
/** 秘密のメモの本文を書けるのは、画面（app）だけ。エージェントは暗号文を作れない・読めない */
const SECRET_WRITER = "app";

/** ヘッダー画像のリンク。http(s) だけ（javascript: などは受けない）。空・不正は null */
export function normalizeImageUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, MEMO_LIMITS.image);
  if (!t) return null;
  try {
    const u = new URL(t);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export class MemoError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}

export interface MemoInput {
  title?: string;
  body?: string;
  project?: string | null;
  tags?: string[];
  /** エイリアス（別名）。検索で引く */
  aliases?: string[];
  /** ヘッダー画像のリンク。null・空で外す */
  headerImage?: string | null;
  /** 作るときの親。変えるのは setParent */
  parentId?: number | null;
  /** 秘密にする・戻す。true なら body は暗号文、false なら平文を同時に渡す（画面だけ） */
  secret?: boolean;
}

interface MemoRow {
  id: number;
  title: string;
  body: string;
  project: string | null;
  parent_id: number | null;
  author: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  pinned_at: number | null;
  header_image: string | null;
  secret: number;
  aliases: string | null;
}

/** 空白をまとめ、前後を落とす */
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** タグ: 先頭の # を外し、重複を除いて、決まった数まで */
export function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== "string") continue;
    const v = clean(t.replace(/^#+/, "")).slice(0, MEMO_LIMITS.tag);
    if (v && !out.includes(v)) out.push(v);
  }
  return out.slice(0, MEMO_LIMITS.tags);
}

/** 一覧に出す本文の頭。見出し・箇条書き・表の記号は落とす */
export function excerptOf(body: string): string {
  return clean(
    body
      // html の箱の中身は一覧に出さない
      .replace(/^\s*```(?:html|json)\s*$[\s\S]*?^\s*```\s*$/gm, "")
      .replace(/^\s*```.*$/gm, "")
      .replace(/^\s*(#+|[-*+>]|\d+\.)\s+/gm, "")
      .replace(/^\s*\[[ xX]\]\s+/gm, "")
      .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, "")
      .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
      .replace(/(\*\*|__|~~|`)/g, "")
      .replace(/\|/g, " "),
  ).slice(0, 140);
}

/** 題が空なら、本文の最初の行（見出しの # は外す） */
export function memoTitle(title: string, body: string): string {
  const t = clean(title);
  if (t) return t.slice(0, MEMO_LIMITS.title);
  const first = body.split("\n").map((l) => clean(l.replace(/^#+\s*/, ""))).find(Boolean) ?? "";
  return first.slice(0, 60) || "無題のメモ";
}

export class MemoStore {
  /** アプリ全体の検索（/api/search）にも載せる。アーカイブしたものは外す */
  private search: SearchIndex;

  constructor(private db: Database) {
    this.search = new SearchIndex(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS memo_projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        project_id INTEGER REFERENCES memo_projects(id),
        author TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        archived_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS memos_updated ON memos(updated_at);
      CREATE TABLE IF NOT EXISTS memo_tags (
        memo_id INTEGER NOT NULL REFERENCES memos(id),
        tag TEXT NOT NULL,
        PRIMARY KEY (memo_id, tag)
      );
      CREATE INDEX IF NOT EXISTS memo_tags_tag ON memo_tags(tag);
      CREATE TABLE IF NOT EXISTS memo_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        memo_id INTEGER NOT NULL REFERENCES memos(id),
        at INTEGER NOT NULL,
        author TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        project TEXT,
        tags TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS memo_events_memo ON memo_events(memo_id);
      -- 消したメモの印。ほかの端末が写しを消せるように、いつ消したかを残す
      CREATE TABLE IF NOT EXISTS memo_deleted (
        memo_id INTEGER PRIMARY KEY,
        at INTEGER NOT NULL
      );
    `);
    // ネスト（親のメモ）。前の版の DB には列が無い
    const cols = (db.query("PRAGMA table_info(memos)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("parent_id")) db.exec("ALTER TABLE memos ADD COLUMN parent_id INTEGER REFERENCES memos(id)");
    db.exec("CREATE INDEX IF NOT EXISTS memos_parent ON memos(parent_id)");
    // ピン留め（一覧の一番上に固定）
    if (!cols.includes("pinned_at")) db.exec("ALTER TABLE memos ADD COLUMN pinned_at INTEGER");
    if (!cols.includes("header_image")) db.exec("ALTER TABLE memos ADD COLUMN header_image TEXT");
    // 秘密（E2EE）。body は暗号文。消した本文が空きページに残らないよう、消す・上書きするときは中身を潰す
    if (!cols.includes("secret")) db.exec("ALTER TABLE memos ADD COLUMN secret INTEGER NOT NULL DEFAULT 0");
    // エイリアス（別名）。JSON の配列。検索で引くだけなので、タグのような別表にしない
    if (!cols.includes("aliases")) db.exec("ALTER TABLE memos ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]'");
    db.exec("PRAGMA secure_delete = ON");
    // 鍵束（暗号化された MK の包み）。1 件だけ。サーバーは中身を読めない
    db.exec(`
      CREATE TABLE IF NOT EXISTS memo_keyring (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        keyring TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    // アーカイブ済みの親の下に残っている子・孫も、まとめてアーカイブ済みにする（以前は親だけだった）
    this.db.transaction(() => {
      const roots = this.db.query("SELECT c.id FROM memos c JOIN memos p ON c.parent_id = p.id WHERE p.archived_at IS NOT NULL AND c.archived_at IS NULL").all() as { id: number }[];
      for (const { id } of roots) for (const d of [id, ...this.descendants(id)]) this.archiveOne(d, "app", Date.now());
    })();
    // 起動時に索引を合わせる（中身が同じなら upsert は何もしない）
    const ids = this.db.query("SELECT id FROM memos WHERE archived_at IS NULL").all() as { id: number }[];
    for (const { id } of ids) this.index(this.get(id)!);
  }

  private index(m: Memo) {
    if (m.archivedAt) return this.search.remove("memo", String(m.id));
    const meta = [m.project, ...m.tags.map((t) => `#${t}`), ...(m.aliases ?? [])].filter(Boolean).join(" ");
    // 秘密のメモは本文（暗号文）を索引に入れない。題・プロジェクト・タグだけ
    const body = m.secret ? "" : m.body;
    this.search.upsert("memo", String(m.id), m.title, meta ? `${meta}\n${body}` : body, m.updatedAt);
  }

  private row(id: number): MemoRow | null {
    return this.db
      .query("SELECT m.*, p.name AS project FROM memos m LEFT JOIN memo_projects p ON p.id = m.project_id WHERE m.id = ?")
      .get(id) as MemoRow | null;
  }

  private tagsOf(id: number): string[] {
    return (this.db.query("SELECT tag FROM memo_tags WHERE memo_id = ? ORDER BY rowid").all(id) as { tag: string }[]).map((r) => r.tag);
  }

  private projectId(name: string | null | undefined, now: number): number | null {
    const v = clean(name ?? "").slice(0, MEMO_LIMITS.project);
    if (!v) return null;
    this.db.query("INSERT INTO memo_projects (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING").run(v, now);
    return (this.db.query("SELECT id FROM memo_projects WHERE name = ?").get(v) as { id: number }).id;
  }

  private setTags(id: number, tags: string[]) {
    this.db.query("DELETE FROM memo_tags WHERE memo_id = ?").run(id);
    const ins = this.db.query("INSERT INTO memo_tags (memo_id, tag) VALUES (?, ?)");
    for (const t of tags) ins.run(id, t);
  }

  private event(m: Memo, kind: MemoEvent["kind"], author: string, at: number) {
    this.db
      .query("INSERT INTO memo_events (memo_id, at, author, kind, title, body, project, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(m.id, at, author, kind, m.title, m.body, m.project, JSON.stringify(m.tags));
  }

  /** 同期用: この時刻以降に変わったメモ（アーカイブも含む、全文） */
  changedSince(since: number): Memo[] {
    const rows = this.db.query("SELECT id FROM memos WHERE updated_at >= ? ORDER BY updated_at").all(since) as { id: number }[];
    return rows.map((r) => this.get(r.id)!);
  }

  get(id: number): Memo | null {
    const r = this.row(id);
    if (!r) return null;
    return {
      id: r.id,
      title: r.title,
      body: r.body,
      project: r.project,
      tags: this.tagsOf(r.id),
      aliases: parseAliases(r.aliases),
      parentId: r.parent_id,
      author: r.author,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      archivedAt: r.archived_at,
      pinnedAt: r.pinned_at,
      headerImage: r.header_image,
      ...(r.secret ? { secret: true } : {}),
    };
  }

  private must(id: number): Memo {
    const m = this.get(id);
    if (!m) throw new MemoError("このメモは無い", 404);
    return m;
  }

  /** 秘密のメモに書く本文は暗号文だけ。形を確かめる（中身は読めない）。切り詰めない */
  private secretBody(body: string): string {
    if (!isEnvelope(body)) throw new MemoError("秘密のメモの本文は暗号文でなければならない", 400);
    if (body.length > MEMO_LIMITS.secretBody) throw new MemoError("本文が大きすぎる", 400);
    return body;
  }

  create(input: MemoInput, author: string, now = Date.now()): Memo {
    // 秘密のメモは、新しく作るときは作れない（id が暗号文に結び付くので、作ってから秘密にする）
    if (input.secret) throw new MemoError("秘密にするのは、作ったあとで（メモの id が要る）", 400);
    const body = (input.body ?? "").slice(0, MEMO_LIMITS.body);
    if (!clean(input.title ?? "") && !body.trim()) throw new MemoError("題か本文が要る", 400);
    return this.db.transaction(() => {
      const r = this.db
        .query("INSERT INTO memos (title, body, project_id, author, created_at, updated_at, header_image, aliases) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(memoTitle(input.title ?? "", body), body, this.projectId(input.project, now), author, now, now, normalizeImageUrl(input.headerImage), JSON.stringify(normalizeAliases(input.aliases)));
      const id = Number(r.lastInsertRowid);
      this.setTags(id, normalizeTags(input.tags));
      // 親が消えていても書いた分は失わない（オフラインで作ったメモが同期で止まらないように）
      if (input.parentId && this.get(input.parentId)) this.db.query("UPDATE memos SET parent_id = ? WHERE id = ?").run(input.parentId, id);
      const m = this.must(id);
      this.event(m, "create", author, now);
      this.index(m);
      return m;
    })();
  }

  /** 親を変える。null で一番上へ。自分や自分の子孫は親にできない */
  setParent(id: number, parentId: number | null, now = Date.now()): Memo {
    return this.db.transaction(() => {
      const cur = this.must(id);
      if (parentId !== null) {
        for (let p: Memo | null = this.must(parentId); p; p = p.parentId ? this.get(p.parentId) : null)
          if (p.id === id) throw new MemoError("自分や自分の子のメモは親にできない", 400);
      }
      if (cur.parentId === parentId) return cur;
      const at = Math.max(now, cur.updatedAt + 1);
      this.db.query("UPDATE memos SET parent_id = ?, updated_at = ? WHERE id = ?").run(parentId, at, id);
      return this.must(id);
    })();
  }

  /**
   * 書き換える。baseUpdatedAt を渡すと、その後に誰か（別の端末・AI）が変えていたら 409 にする。
   * 渡さなかった項目はそのまま
   */
  update(id: number, input: MemoInput & { baseUpdatedAt?: number }, author: string, now = Date.now()): Memo {
    return this.db.transaction(() => {
      const cur = this.must(id);
      if (input.baseUpdatedAt !== undefined && input.baseUpdatedAt !== cur.updatedAt)
        throw new MemoError("ほかで書き換えられています。開き直してください", 409);
      const toSecret = input.secret === true && !cur.secret;
      const toPlain = input.secret === false && !!cur.secret;
      if (input.body !== undefined && (cur.secret || input.secret) && author !== SECRET_WRITER) throw new MemoError("秘密のメモの本文は画面からだけ書き換えられる", 409);
      if (toSecret && (typeof input.body !== "string" || input.body === cur.body)) throw new MemoError("秘密にするには、暗号化した本文を一緒に渡す", 400);
      if (toPlain && (typeof input.body !== "string" || isEnvelope(input.body))) throw new MemoError("秘密をやめるには、開いた本文を一緒に渡す", 400);
      const secret = toSecret ? true : toPlain ? false : !!cur.secret;
      const body = input.body !== undefined ? (secret ? this.secretBody(input.body) : input.body.slice(0, MEMO_LIMITS.body)) : cur.body;
      // 秘密のメモの題は、本文（暗号文）の先頭から作らない
      const title = input.title !== undefined ? memoTitle(input.title, secret ? "" : body) : cur.title;
      const projectId = input.project !== undefined ? this.projectId(input.project, now) : this.projectId(cur.project, now);
      const tags = input.tags !== undefined ? normalizeTags(input.tags) : cur.tags;
      const headerImage = input.headerImage !== undefined ? normalizeImageUrl(input.headerImage) : cur.headerImage ?? null;
      const aliases = input.aliases !== undefined ? normalizeAliases(input.aliases) : (cur.aliases ?? []);
      const same = !toSecret && !toPlain && headerImage === (cur.headerImage ?? null) && aliases.join("\n") === (cur.aliases ?? []).join("\n") && title === cur.title && body === cur.body && (input.project === undefined || clean(input.project ?? "") === (cur.project ?? "")) && tags.join("\n") === cur.tags.join("\n");
      if (same) return cur;
      // 同じ時刻に2回保存しても baseUpdatedAt が区別できるように進める
      const at = Math.max(now, cur.updatedAt + 1);
      this.db.query("UPDATE memos SET title = ?, body = ?, project_id = ?, header_image = ?, secret = ?, aliases = ?, updated_at = ? WHERE id = ?").run(title, body, projectId, headerImage, secret ? 1 : 0, JSON.stringify(aliases), at, id);
      this.setTags(id, tags);
      // 秘密にした: 前の版の平文を、履歴・索引から消す（履歴の本文は空にする）
      if (toSecret) this.scrubHistory(id);
      const m = this.must(id);
      this.event(m, "edit", author, at);
      this.index(m);
      if (toSecret) this.reclaim();
      return m;
    })();
  }

  /** このメモの履歴の本文を空にする（秘密にしたとき。題・日時・誰が書いたかは残す） */
  private scrubHistory(id: number) {
    this.db.query("UPDATE memo_events SET body = '' WHERE memo_id = ?").run(id);
  }

  /** 消した平文が DB のファイル（空きページ・WAL）に残らないようにする。secure_delete で上書き済みなので、WAL を畳む */
  private reclaim() {
    try {
      // FTS5 は消した行の 3 文字の断片を、古い塊が畳まれるまで持つ。畳んで書き直す
      this.db.exec("INSERT INTO search_fts(search_fts) VALUES('optimize')");
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      /* 使われている最中は畳めない。次の機会に */
    }
  }

  /** 本文の最後に足す（AI の追記用）。空行で区切る */
  append(id: number, text: string, author: string, now = Date.now()): Memo {
    const add = text.trim();
    if (!add) throw new MemoError("足す文が空", 400);
    return this.db.transaction(() => {
      const cur = this.must(id);
      if (cur.archivedAt) throw new MemoError("アーカイブしたメモには足せない", 409);
      if (cur.secret) throw new MemoError("秘密のメモには足せない（本文は暗号化されている）", 409);
      return this.update(id, { body: cur.body.trimEnd() ? `${cur.body.trimEnd()}\n\n${add}` : add }, author, now);
    })();
  }

  /** アーカイブするとピン留めは外れる。すでにアーカイブ済みなら何もしない */
  private archiveOne(id: number, author: string, now: number): boolean {
    const cur = this.must(id);
    if (cur.archivedAt) return false;
    const at = Math.max(now, cur.updatedAt + 1);
    this.db.query("UPDATE memos SET archived_at = ?, pinned_at = NULL, updated_at = ? WHERE id = ?").run(at, at, id);
    const m = this.must(id);
    this.event(m, "archive", author, at);
    this.index(m);
    return true;
  }

  /** このメモの子・孫…（親から近い順） */
  private descendants(id: number): number[] {
    const out: number[] = [];
    const seen = new Set<number>([id]);
    for (let queue = [id]; queue.length; ) {
      const next: number[] = [];
      for (const p of queue) for (const r of this.db.query("SELECT id FROM memos WHERE parent_id = ?").all(p) as { id: number }[]) if (!seen.has(r.id)) (seen.add(r.id), out.push(r.id), next.push(r.id));
      queue = next;
    }
    return out;
  }

  /** アーカイブすると、子・孫もまとめてアーカイブする。戻すのはそのメモだけ */
  setArchived(id: number, archived: boolean, author: string, now = Date.now()): Memo {
    return this.db.transaction(() => {
      const cur = this.must(id);
      if (!!cur.archivedAt === archived) return cur;
      if (archived) {
        this.archiveOne(id, author, now);
        for (const d of this.descendants(id)) this.archiveOne(d, author, now);
        return this.must(id);
      }
      const at = Math.max(now, cur.updatedAt + 1);
      this.db.query("UPDATE memos SET archived_at = NULL, updated_at = ? WHERE id = ?").run(at, id);
      const m = this.must(id);
      this.event(m, "restore", author, at);
      this.index(m);
      return m;
    })();
  }

  /** ピン留め・外す。同期で他の端末に届くよう更新時刻を進める。アーカイブしたメモは留められない */
  setPinned(id: number, pinned: boolean, now = Date.now()): Memo {
    return this.db.transaction(() => {
      const cur = this.must(id);
      if (!!cur.pinnedAt === pinned) return cur;
      if (pinned && cur.archivedAt) throw new MemoError("アーカイブしたメモは留められない", 409);
      const at = Math.max(now, cur.updatedAt + 1);
      this.db.query("UPDATE memos SET pinned_at = ?, updated_at = ? WHERE id = ?").run(pinned ? at : null, at, id);
      return this.must(id);
    })();
  }

  /**
   * 完全に消す（履歴・タグも）。子のメモは消さずに、このメモの親へ繋ぎ直す。
   * ほかの端末が写しを消せるよう memo_deleted に残す
   */
  delete(id: number, now = Date.now()): void {
    this.db.transaction(() => {
      const cur = this.must(id);
      const at = Math.max(now, cur.updatedAt + 1);
      // 子の親を付け替えるので、子の更新時刻も進めて同期に載せる
      this.db.query("UPDATE memos SET parent_id = ?, updated_at = ? WHERE parent_id = ?").run(cur.parentId, at, id);
      this.db.query("DELETE FROM memo_tags WHERE memo_id = ?").run(id);
      this.db.query("DELETE FROM memo_events WHERE memo_id = ?").run(id);
      this.db.query("DELETE FROM memos WHERE id = ?").run(id);
      this.db.query("INSERT INTO memo_deleted (memo_id, at) VALUES (?, ?) ON CONFLICT(memo_id) DO UPDATE SET at = excluded.at").run(id, at);
      this.search.remove("memo", String(id));
    })();
  }

  /** 鍵束（暗号化された包み）。サーバーは中身を読めない。無ければ null */
  keyring(): { keyring: unknown; updatedAt: number } | null {
    const r = this.db.query("SELECT keyring, updated_at FROM memo_keyring WHERE id = 1").get() as { keyring: string; updated_at: number } | null;
    return r ? { keyring: JSON.parse(r.keyring), updatedAt: r.updated_at } : null;
  }

  /** 鍵束を置く。作るとき baseUpdatedAt は不要、替えるときは今の更新時刻を渡す（取り違えて上書きしないため） */
  putKeyring(keyring: unknown, baseUpdatedAt: number | undefined, now = Date.now()): { updatedAt: number } {
    try {
      parseKeyring(keyring);
    } catch (e) {
      throw new MemoError(e instanceof Error ? e.message : "鍵束の形が不正", 400);
    }
    const text = JSON.stringify(keyring);
    if (text.length > 16_000) throw new MemoError("鍵束が大きすぎる", 400);
    return this.db.transaction(() => {
      const cur = this.keyring();
      if (cur && baseUpdatedAt !== cur.updatedAt) throw new MemoError("鍵束はほかで変えられています。開き直してください", 409);
      const at = Math.max(now, (cur?.updatedAt ?? 0) + 1);
      this.db.query("INSERT INTO memo_keyring (id, keyring, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET keyring = excluded.keyring, updated_at = excluded.updated_at").run(text, at);
      return { updatedAt: at };
    })();
  }

  /** 同期用: この時刻以降に消えたメモの id */
  deletedSince(since: number): number[] {
    return (this.db.query("SELECT memo_id FROM memo_deleted WHERE at >= ? ORDER BY at").all(since) as { memo_id: number }[]).map((r) => r.memo_id);
  }

  history(id: number): MemoEvent[] {
    this.must(id);
    const rows = this.db.query("SELECT * FROM memo_events WHERE memo_id = ? ORDER BY id DESC").all(id) as {
      id: number;
      at: number;
      author: string;
      kind: MemoEvent["kind"];
      title: string;
      body: string;
      project: string | null;
      tags: string;
    }[];
    return rows.map((r) => ({ id: r.id, at: r.at, author: r.author, kind: r.kind, title: r.title, body: r.body, project: r.project, tags: JSON.parse(r.tags) as string[] }));
  }

  /**
   * 一覧。q は空白区切りの語を AND で、題・本文・タグ・プロジェクトから探す（MEMO-9 はそのメモにも当たり、一番上に出る）。
   * project="" は「プロジェクトなし」。projects・tags は絞り込み用に、アーカイブ以外の件数を返す
   */
  list(opts: { q?: string; project?: string | null; tag?: string | null; archived?: boolean; limit?: number; parent?: number | null } = {}): MemoList {
    // 親を指定した一覧（子のメモ）は、アーカイブ済みも含める
    const where = opts.parent ? ["1=1"] : [opts.archived ? "m.archived_at IS NOT NULL" : "m.archived_at IS NULL"];
    const args: (string | number)[] = [];
    if (opts.project === "") where.push("m.project_id IS NULL");
    else if (opts.project) {
      where.push("p.name = ?");
      args.push(opts.project);
    }
    if (opts.parent) {
      where.push("m.parent_id = ?");
      args.push(opts.parent);
    }
    if (opts.tag) {
      // email を選ぶと、email/… のネストしたタグも入る（LIKE を使わず、前方一致を substr で見る）
      where.push("EXISTS (SELECT 1 FROM memo_tags t WHERE t.memo_id = m.id AND (t.tag = ? OR substr(t.tag, 1, ?) = ?))");
      args.push(opts.tag, opts.tag.length + TAG_SEP.length, opts.tag + TAG_SEP);
    }
    let exact = 0;
    for (const w of clean(opts.q ?? "").split(" ").filter(Boolean).slice(0, 8)) {
      const byNumber = memoIdOf(w);
      if (byNumber !== null) exact = byNumber;
      const like = `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(
        `(m.title LIKE ? ESCAPE '\\' OR (m.secret = 0 AND m.body LIKE ? ESCAPE '\\') OR p.name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM memo_tags t WHERE t.memo_id = m.id AND t.tag LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM json_each(m.aliases) a WHERE a.value LIKE ? ESCAPE '\\')${byNumber !== null ? " OR m.id = ?" : ""})`,
      );
      args.push(like, like, like, like, like);
      if (byNumber !== null) args.push(byNumber);
    }
    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
    const rows = this.db
      .query(
        `SELECT m.id, m.title, m.body, p.name AS project, m.parent_id, m.updated_at, m.archived_at, m.pinned_at, m.header_image, m.secret, m.aliases FROM memos m
         LEFT JOIN memo_projects p ON p.id = m.project_id
         WHERE ${where.join(" AND ")} ORDER BY m.id = ${exact} DESC, m.pinned_at IS NOT NULL DESC, m.updated_at DESC LIMIT ${limit}`,
      )
      .all(...args) as { id: number; title: string; body: string; project: string | null; parent_id: number | null; updated_at: number; archived_at: number | null; pinned_at: number | null; header_image: string | null; secret: number; aliases: string | null }[];
    const tagRows = rows.length
      ? (this.db.query(`SELECT memo_id, tag FROM memo_tags WHERE memo_id IN (${rows.map(() => "?").join(",")}) ORDER BY rowid`).all(...rows.map((r) => r.id)) as {
          memo_id: number;
          tag: string;
        }[])
      : [];
    const memos: MemoSummary[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      excerpt: r.secret ? "" : excerptOf(r.body),
      project: r.project,
      tags: tagRows.filter((t) => t.memo_id === r.id).map((t) => t.tag),
      aliases: parseAliases(r.aliases),
      parentId: r.parent_id,
      updatedAt: r.updated_at,
      archived: r.archived_at !== null,
      pinned: r.pinned_at !== null,
      headerImage: r.header_image,
      ...(r.secret ? { secret: true } : {}),
    }));
    const projects = this.db
      .query(
        `SELECT p.name AS name, COUNT(m.id) AS count FROM memo_projects p
         LEFT JOIN memos m ON m.project_id = p.id AND m.archived_at IS NULL
         GROUP BY p.id HAVING count > 0 ORDER BY MAX(m.updated_at) DESC`,
      )
      .all() as { name: string; count: number }[];
    const tags = this.db
      .query(
        `SELECT t.tag AS name, COUNT(*) AS count FROM memo_tags t JOIN memos m ON m.id = t.memo_id
         WHERE m.archived_at IS NULL GROUP BY t.tag ORDER BY count DESC, name LIMIT 100`,
      )
      .all() as { name: string; count: number }[];
    return { memos, projects, tags };
  }
}
