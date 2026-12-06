// タスクの滞留（最後に動いてから状態ごとの日数を過ぎた、開いているもの）
import { describe, expect, test } from "bun:test";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { DAY_MS, DEFAULT_STALE_RULE, parseStaleRule, staleDays } from "../src/shared/stale";

const fresh = () => new TaskStore(new Store(":memory:").db);
const NOW = Date.UTC(2026, 11, 6, 3);
const ago = (d: number) => NOW - d * DAY_MS;

/** 状態と最後に動いた時刻を決めて作る（updated_at は create の now） */
function seed(s: TaskStore) {
  const mk = (title: string, status: "inbox" | "todo" | "doing" | "done", days: number, extra: { due?: string; project?: string } = {}) =>
    s.create({ title, status, ...extra }, "app", ago(days));
  return {
    todoOld: mk("Todo 42日", "todo", 42, { project: "仕事" }),
    todoOlder: mk("Todo 50日", "todo", 50),
    todoFresh: mk("Todo 13日", "todo", 13),
    todoDue: mk("Todo 期日あり 20日", "todo", 20, { due: "2026-12-01" }),
    inboxOld: mk("BackLog 8日", "inbox", 8),
    inboxFresh: mk("BackLog 6日", "inbox", 6),
    doingOld: mk("AI-Driven 2日", "doing", 2),
    doingFresh: mk("AI-Driven 半日", "doing", 0.5),
    doneOld: mk("Done 100日", "done", 100),
  };
}

describe("しきい値の設定", () => {
  test("既定は doing 1日 / todo 14日 / inbox 7日", () => {
    expect(DEFAULT_STALE_RULE).toEqual({ doing: 1, todo: 14, inbox: 7 });
    expect(parseStaleRule(undefined)).toEqual(DEFAULT_STALE_RULE);
    expect(parseStaleRule("")).toEqual(DEFAULT_STALE_RULE);
  });

  test("PLASMOD_STALE_DAYS の形（書いた状態だけ変わる・読めないものは無視・0 で見ない）", () => {
    expect(parseStaleRule("doing=2,todo=30")).toEqual({ doing: 2, todo: 30, inbox: 7 });
    expect(parseStaleRule(" TODO : 3 , inbox=0, done=5, doing=x")).toEqual({ doing: 1, todo: 3, inbox: 0 });
  });

  test("staleDays: しきい値ちょうどから滞留。Done と 0 の状態は見ない", () => {
    const rule = DEFAULT_STALE_RULE;
    expect(staleDays({ status: "todo", updatedAt: ago(14) }, rule, NOW)).toBe(14);
    expect(staleDays({ status: "todo", updatedAt: ago(13.9) }, rule, NOW)).toBeNull();
    expect(staleDays({ status: "doing", updatedAt: ago(1.5) }, rule, NOW)).toBe(1);
    expect(staleDays({ status: "done", updatedAt: ago(100) }, rule, NOW)).toBeNull();
    expect(staleDays({ status: "inbox", updatedAt: ago(100) }, { ...rule, inbox: 0 }, NOW)).toBeNull();
  });
});

describe("一覧の滞留", () => {
  test("滞留で絞ると、状態ごとのしきい値を過ぎたものだけが、長く動いていない順に出る", () => {
    const s = fresh();
    const t = seed(s);
    const v = s.view({ status: ["inbox", "todo", "doing"], stale: true, staleRule: DEFAULT_STALE_RULE }, NOW);
    expect(v.tasks.map((x) => x.title)).toEqual([t.todoOlder, t.todoOld, t.todoDue, t.inboxOld, t.doingOld].map((x) => x.title));
    expect(v.stale).toEqual({ rule: DEFAULT_STALE_RULE, counts: { inbox: 1, todo: 3, doing: 1 } });
  });

  test("状態の絞り込み（Todo だけ）と組み合わせられる", () => {
    const s = fresh();
    const t = seed(s);
    const v = s.view({ status: ["todo"], stale: true, staleRule: DEFAULT_STALE_RULE }, NOW);
    expect(v.tasks.map((x) => x.id)).toEqual([t.todoOlder.id, t.todoOld.id, t.todoDue.id]);
  });

  test("しきい値を変えると当たるものが変わる（0 の状態は出ない）", () => {
    const s = fresh();
    const t = seed(s);
    const rule = { doing: 0, todo: 45, inbox: 5 };
    const v = s.view({ status: ["inbox", "todo", "doing"], stale: true, staleRule: rule }, NOW);
    expect(v.tasks.map((x) => x.id)).toEqual([t.todoOlder.id, t.inboxOld.id, t.inboxFresh.id]);
    expect(v.stale?.counts).toEqual({ inbox: 2, todo: 1, doing: 0 });
  });

  test("プロジェクトと語の絞り込みは滞留の件数にも効く", () => {
    const s = fresh();
    seed(s);
    expect(s.view({ project: "仕事", staleRule: DEFAULT_STALE_RULE }, NOW).stale?.counts).toEqual({ inbox: 0, todo: 1, doing: 0 });
    expect(s.view({ q: "BackLog", staleRule: DEFAULT_STALE_RULE }, NOW).stale?.counts).toEqual({ inbox: 1, todo: 0, doing: 0 });
  });

  test("動けば滞留から外れる（updated_at が進む）", () => {
    const s = fresh();
    const t = seed(s);
    s.update(t.todoOld.id, { title: "Todo 42日（見直した）" }, "app", NOW);
    const v = s.view({ stale: true, staleRule: DEFAULT_STALE_RULE }, NOW);
    expect(v.tasks.some((x) => x.id === t.todoOld.id)).toBe(false);
    expect(v.stale?.counts.todo).toBe(2);
  });
});

describe("今までの一覧・レポートは変わらない", () => {
  test("滞留で絞らないときの並び（期日順→新しい順）と件数は今までどおり", () => {
    const s = fresh();
    const t = seed(s);
    const v = s.view({ status: ["inbox", "todo", "doing"], staleRule: DEFAULT_STALE_RULE }, NOW);
    expect(v.tasks[0].id).toBe(t.todoDue.id);
    expect(v.tasks.map((x) => x.id)).toEqual(s.list({ status: ["inbox", "todo", "doing"], limit: 300 }).map((x) => x.id));
    expect(v.tasks.length).toBe(8);
    expect(v.counts).toEqual({ inbox: 2, todo: 4, doing: 2, done: 1 });
    // 滞留で絞っても、状態ごとの件数（タブの数）は変わらない
    expect(s.view({ status: ["inbox", "todo", "doing"], stale: true, staleRule: DEFAULT_STALE_RULE }, NOW).counts).toEqual(v.counts);
  });

  test("レポート（summary）の自分のタスクは今までどおり", () => {
    const s = fresh();
    seed(s);
    const mine = s.summary(NOW).mine;
    expect(mine.map((m) => m.title)).toEqual(["Todo 期日あり 20日", "Todo 50日", "Todo 42日", "Todo 13日"]);
    expect(mine.map((m) => m.idleDays)).toEqual([20, 50, 42, 13]);
  });
});
