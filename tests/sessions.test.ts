import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeClient } from "../src/server/bridge";
import { approvalBody as buildApprovalBody, HermesApi, parseHermesApi, SessionService, textOf, toolLabel } from "../src/server/sessions";

// ---- 偽の Hermes API サーバー ----
const KEY = "test-key";
const sessions: { id: string; title: string; updated_at: number; source?: string }[] = [
  { id: "s1", title: "朝の振り分け", updated_at: 1_700_000_000 },
  { id: "cron_f430d6d69d61_20261022_080035", title: "見回り · Oct 22 08:06", updated_at: 1_699_999_000, source: "cron" },
  { id: "x9", title: "source だけで分かる回", updated_at: 1_699_998_000, source: "cron" },
];
const messages: Record<string, { role: string; content: unknown; tool_calls?: unknown[]; timestamp?: number; display_kind?: string }[]> = {
  s1: [
    { role: "system", content: "隠す" },
    { role: "user", content: "おはよう" },
    { role: "assistant", content: [{ type: "text", text: "おはようございます" }] },
  ],
};
let server: ReturnType<typeof Bun.serve>;
let approvalBody: unknown = null;
let approvalGiven: (() => void) | null = null;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.headers.get("Authorization") !== `Bearer ${KEY}`) return new Response("no", { status: 401 });
      const url = new URL(req.url);
      const p = url.pathname.replace(/^\/p\/acct1/, "");
      if (p === "/api/sessions" && req.method === "GET") return Response.json({ sessions });
      if (p === "/api/sessions" && req.method === "POST") {
        const { title } = (await req.json()) as { title: string };
        // Hermes と同じ: 題名の重複は 400
        const dup = sessions.find((x) => x.title === title);
        // Python の json と同じく日本語は \uXXXX で返す
        if (dup) {
          const json = JSON.stringify({ error: { message: `Title '${title}' is already in use by session ${dup.id}`, code: "invalid_title" } });
          return new Response(json.replace(/[\u0080-￿]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`), { status: 400, headers: { "Content-Type": "application/json" } });
        }
        const s = { id: `s${sessions.length + 1}`, title, updated_at: 1_700_000_100 };
        sessions.push(s);
        messages[s.id] = [];
        return Response.json({ session: s });
      }
      if (p === "/v1/runs/run_1/approval" && req.method === "POST") {
        approvalBody = await req.json();
        approvalGiven?.();
        return Response.json({ resolved: 1 });
      }
      const m = p.match(/^\/api\/sessions\/([^/]+)\/(messages|chat\/stream)$/);
      if (m && m[2] === "messages") {
        // Hermes と同じ: limit があれば新しい方から offset 件飛ばして limit 件（並びは古い順）、無ければ最新の500件
        const all = messages[m[1]] ?? [];
        const limit = Number(url.searchParams.get("limit") ?? 500);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return Response.json({ messages: all.slice().reverse().slice(offset).slice(0, limit).reverse() });
      }
      if (m && m[2] === "chat/stream") {
        const { input } = (await req.json()) as { input: string };
        const body = [
          ": keepalive\n\n",
          `event: tool.started\ndata: ${JSON.stringify({ tool_name: "web_search", preview: "平遥古城", args: { query: "平遥古城 観光車" } })}\n\n`,
          `event: assistant.delta\ndata: ${JSON.stringify({ delta: "了解、" })}\n\n`,
          `event: assistant.delta\ndata: ${JSON.stringify({ delta: "調べます" })}\n\n`,
          `event: run.completed\ndata: {}\n\n`,
        ];
        if (input.includes("断られる")) {
          // Hermes と同じ: API で始まっていないセッションには 200 で返したうえで error イベントを流す（#99）
          return new Response(`event: error\ndata: ${JSON.stringify({ error: "permission_denied" })}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
        }
        if (input.includes("道具")) {
          // 道具を使っている途中（記録にはまだ載っていない）
          messages[m[1]].push({ role: "user", content: input });
          return new Response(new ReadableStream({
            async start(c) {
              c.enqueue(new TextEncoder().encode(`event: tool.started\ndata: ${JSON.stringify({ tool_name: "skill_view", args: { name: "travel-lodging" } })}\n\n`));
              await Bun.sleep(300);
              c.enqueue(new TextEncoder().encode("event: run.completed\ndata: {}\n\n"));
              c.close();
            },
          }), { headers: { "Content-Type": "text/event-stream" } });
        }
        if (input.includes("危険")) {
          // Hermes と同じ: 承認待ちを流し、答えが来るまでターンを止める
          return new Response(new ReadableStream({
            async start(c) {
              c.enqueue(new TextEncoder().encode(`event: approval.request\ndata: ${JSON.stringify({ event: "approval.request", run_id: "run_1", request_id: "prm_1", execution_generation: 3, command: "rm -rf /tmp/x", description: "再帰削除", choices: ["once", "session", "deny"] })}\n\n`));
              await new Promise<void>((r) => (approvalGiven = r));
              c.enqueue(new TextEncoder().encode("event: run.completed\ndata: {}\n\n"));
              c.close();
            },
          }), { headers: { "Content-Type": "text/event-stream" } });
        }
        if (input.includes("ゆっくり")) {
          // Hermes が走り出した時点で発言を履歴に書き、返事はまだ流している途中
          messages[m[1]].push({ role: "user", content: input });
          return new Response(new ReadableStream({
            async start(c) {
              c.enqueue(new TextEncoder().encode(`event: assistant.delta\ndata: ${JSON.stringify({ delta: "考え中" })}\n\n`));
              await Bun.sleep(300);
              messages[m[1]].push({ role: "assistant", content: "考え中" });
              c.enqueue(new TextEncoder().encode("event: run.completed\ndata: {}\n\n"));
              c.close();
            },
          }), { headers: { "Content-Type": "text/event-stream" } });
        }
        messages[m[1]].push({ role: "user", content: input }, { role: "assistant", content: "了解、調べます" });
        return new Response(new ReadableStream({
          start(c) {
            for (const b of body) c.enqueue(new TextEncoder().encode(b));
            c.close();
          },
        }), { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("nf", { status: 404 });
    },
  });
});
afterAll(() => server.stop(true));

const api = (profile = "default", key = KEY) =>
  new HermesApi(profile, { url: `http://127.0.0.1:${server.port}${profile === "default" ? "" : `/p/${profile}`}`, key });

describe("Hermes の API サーバー", () => {
  test("一覧・履歴（system は除く、配列の content も文字にする）", async () => {
    const list = await api().list();
    expect(list[0]).toMatchObject({ agent: "default", id: "s1", title: "朝の振り分け", last: 1_700_000_000_000 });
    // cron の回は source か id（cron_…）で印を付ける（一覧のトグルで省く）
    expect(list.map((x) => [x.id, x.cron])).toEqual([["s1", false], ["cron_f430d6d69d61_20261022_080035", true], ["x9", true]]);
    expect(await api().messages("s1")).toEqual([
      { role: "user", text: "おはよう" },
      { role: "assistant", text: "おはようございます" },
    ]);
  });

  test("内部通知（display_kind=internal_notification）は notice 付きで返す。本人の発言と区別できる", async () => {
    messages.n1 = [
      { role: "user", content: "調べて" },
      { role: "user", content: "担当の処理が終わった: …", display_kind: "internal_notification" },
    ];
    expect(await api().messages("n1")).toEqual([
      { role: "user", text: "調べて" },
      { role: "user", text: "担当の処理が終わった: …", notice: true },
    ]);
  });

  test("カードから話した最初の発言は notice＋noticeFrom=talk（中央の札用）。ふつうの発言は変えない", async () => {
    const talk = "請求書の確認（相談）\n\nPlasmod のカードについて相談したいです。まだ判断はしていません（カードは残してあります）。\n\nとうまから: 見て";
    messages.t1 = [
      { role: "user", content: talk },
      { role: "assistant", content: "はい" },
      { role: "user", content: "（相談）と書いただけ" },
    ];
    expect(await api().messages("t1")).toEqual([
      { role: "user", text: talk, notice: true, noticeFrom: "talk" },
      { role: "assistant", text: "はい" },
      { role: "user", text: "（相談）と書いただけ" },
    ]);
  });

  test("定期実行の回（cron_ で始まる id）の最初の発言は noticeFrom=cron。ふつうのセッションは変えない", async () => {
    messages.cron_a_1 = [
      { role: "user", content: "見回りをして" },
      { role: "assistant", content: "異常なし" },
    ];
    expect(await api().messages("cron_a_1")).toEqual([
      { role: "user", text: "見回りをして", notice: true, noticeFrom: "cron" },
      { role: "assistant", text: "異常なし" },
    ]);
    messages.plain_1 = [{ role: "user", content: "見回りをして" }];
    expect(await api().messages("plain_1")).toEqual([{ role: "user", text: "見回りをして" }]);
    // 履歴の途中のページ（最初に届いていない）では印を付けない
    messages.cron_b_1 = [1, 2, 3].map((n) => ({ role: "user", content: `u${n}` }));
    const mid = await api().page("cron_b_1", { limit: 2, offset: 0 });
    expect(mid.messages.some((m) => m.noticeFrom)).toBe(false);
  });

  describe("カンバンの通知の見分け（形だけでなくカンバンの記録と突き合わせる）", () => {
    const body = "[kanban] Task t_1 completed.\nTitle: テスト\nResult: できた";
    const now = Date.now();
    const detail = (title: string, at: number) => ({ task: { id: "t_1", title }, events: [{ kind: "completed", created_at: at / 1000, run_id: null, detail: null }] }) as never;
    const old = HermesApi.kanbanTask;
    afterEach(() => {
      HermesApi.kanbanTask = old;
    });
    const read = async (id: string, content: string, at = now) => {
      messages[id] = [{ role: "user", content, timestamp: at / 1000 }];
      return (await api().messages(id))[0];
    };

    test("カードが実在し、題名と出来事の時刻が合えば notice＋noticeFrom=kanban。接頭辞は外す", async () => {
      HermesApi.kanbanTask = async () => detail("テスト", now - 5000);
      expect(await read("k1", body)).toEqual({ role: "user", text: "Task t_1 completed.\nTitle: テスト\nResult: できた", notice: true, noticeFrom: "kanban" });
    });
    test("本人が同じ形を打っても、カードが無ければ本人の発言のまま", async () => {
      HermesApi.kanbanTask = async () => {
        throw new Error("not found");
      };
      expect(await read("k2", body)).toEqual({ role: "user", text: body });
    });
    test("題名が違う・出来事が遠い時刻・口が無いときも本人の発言のまま", async () => {
      HermesApi.kanbanTask = async () => detail("別の題名", now - 5000);
      expect(await read("k3", body)).toEqual({ role: "user", text: body });
      HermesApi.kanbanTask = async () => detail("テスト", now - 3 * 3600_000);
      expect(await read("k4", body)).toEqual({ role: "user", text: body });
      HermesApi.kanbanTask = null;
      expect(await read("k5", body)).toEqual({ role: "user", text: body });
    });
    test("Hermes 本体の内部通知の印があれば、裏づけが取れなくても通知のまま（カンバン札にはしない）", async () => {
      HermesApi.kanbanTask = null;
      messages.k6 = [{ role: "user", content: body, display_kind: "internal_notification", timestamp: now / 1000 }];
      expect((await api().messages("k6"))[0]).toEqual({ role: "user", text: body, notice: true });
    });
  });

  test("途中経過: 記録の tool_calls を 読める言い回しの行にまとめる（道具の結果は出さない）", async () => {
    const now = Date.now();
    const call = (name: string, args: unknown) => ({ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } });
    messages.s9 = [
      { role: "user", content: "平遥の宿" },
      { role: "assistant", content: "", tool_calls: [call("skill_view", { name: "travel-lodging" })], timestamp: now / 1000 - 30 },
      { role: "tool", content: "スキルの中身" },
      { role: "assistant", content: "", tool_calls: [call("web_search", { query: "平遥古城 城墙登城 2026" }), call("web_extract", { urls: ["https://www.pygc.com/single/14"] })], timestamp: now / 1000 - 5 },
      { role: "tool", content: "検索結果" },
    ];
    const ms = await api().messages("s9");
    expect(ms.map((m) => m.role)).toEqual(["user", "steps"]);
    expect(ms[1].steps).toEqual(["スキルを読み込み中: travel-lodging", "ウェブを検索中: 平遥古城 城墙登城 2026", "読み込み中: https://www.pygc.com/single/14"]);
    // アプリから送っていないターン（カンバン）でも、途中経過が新しいうちは作業中
    const svc = new SessionService(null, new Map([["default", api()]]));
    const v = await svc.view("default", "s9");
    expect(v.kind === "chat" && v.working).toBe(true);
    messages.s9.push({ role: "assistant", content: "候補は3つ" });
    const done = await svc.view("default", "s9");
    expect(done.kind === "chat" && [done.working, done.messages.map((m) => m.role)]).toEqual([false, ["user", "steps", "assistant"]]);
  });

  test("切り替えの一覧に出す、最新の返事の1行目（後ろの発言・途中経過は飛ばす。返事が無ければ空）", async () => {
    messages.lr = [
      { role: "user", content: "調べて" },
      { role: "assistant", content: "## 結果\n\n**宿**は3件ありました。\n- A\n- B" },
      { role: "user", content: "ありがとう" },
    ];
    messages.lr0 = [{ role: "user", content: "まだ" }];
    const svc = new SessionService(null, new Map([["default", api()]]));
    expect(await svc.lastLine("default", "lr")).toBe("結果");
    expect(await svc.lastLine("default", "lr0")).toBe("");
  });

  test("toolLabel: 引数の取り方・MCP・引数を出さない道具", () => {
    expect(toolLabel("terminal", { command: "ls -la\nrm x" })).toBe("実行中: ls -la");
    expect(toolLabel("read_file", '{"path": "/home/hermes/notes/plan.md"}')).toBe("読み込み中: plan.md");
    expect(toolLabel("mcp__linear__list_issues", { query: "旅" })).toBe("Linear: list_issues: 旅");
    expect(toolLabel("memory", { action: "add", content: "秘密" })).toBe("メモリを更新中");
    expect(toolLabel("my_tool", "壊れた JSON")).toBe("my_tool");
  });

  test("キーが違えばエラー", async () => {
    await expect(api("default", "wrong").list()).rejects.toThrow("HTTP 401");
  });

  test("新しいセッションを作って1ターン流す。途中経過も view に出る", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const id = await svc.send("acct1", null, "カシュガルの宿を調べて");
    expect(id).toMatch(/^s\d+$/);
    for (let i = 0; i < 50; i++) {
      const v = await svc.view("acct1", id);
      if (v.kind === "chat" && !v.working) break;
      await Bun.sleep(10);
    }
    const v = await svc.view("acct1", id);
    expect(v.kind).toBe("chat");
    if (v.kind === "chat") {
      expect(v.messages.map((m) => m.text)).toEqual(["カシュガルの宿を調べて", "了解、調べます"]);
      expect(v.working).toBe(false);
    }
  });

  test("題名がかぶったら #2・#3 を付けて作り直す（カードから話すと1行目が毎回同じ）", async () => {
    const a = await api().create("カードについて相談したいです");
    const b = await api().create("カードについて相談したいです");
    const c = await api().create("カードについて相談したいです");
    expect(new Set([a, b, c]).size).toBe(3);
    expect(sessions.filter((s) => s.title.startsWith("カードについて相談したいです")).map((s) => s.title)).toEqual([
      "カードについて相談したいです",
      "カードについて相談したいです #2",
      "カードについて相談したいです #3",
    ]);
    // 重複以外の 400 はそのまま投げる
    await expect(api("default", "wrong").create("x")).rejects.toThrow("HTTP 401");
  });

  test("長い日本語の題名がかぶっても #2 で作り直す（エラー文の切り詰めで判定できなかった）", async () => {
    const title = "二枚目の写真を一枚目の天気に合わせて変えてくれる？若干アングルも低くしてほしい".padEnd(60, "。");
    const a = await api().create(title);
    const b = await api().create(title);
    expect(a).not.toBe(b);
    expect(sessions.at(-1)?.title).toBe(`${title} #2`);
  });

  test("アプリから送ったターンの途中経過: 記録に載る前もストリームの道具を出す", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const id = await svc.send("acct1", null, "道具を使って");
    await Bun.sleep(100);
    const mid = await svc.view("acct1", id);
    expect(mid.kind === "chat" && mid.working).toBe(true);
    expect(mid.kind === "chat" && mid.messages.at(-1)).toEqual({ role: "steps", text: "", steps: ["スキルを読み込み中: travel-lodging"] });
  });

  test("承認待ち: ストリームから受けて一覧に出し、答えると Hermes に返す", async () => {
    let changes = 0;
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]), () => changes++);
    const sid = await svc.send("acct1", null, "危険なコマンド");
    for (let i = 0; i < 100 && !svc.pendingApprovals().length; i++) await Bun.sleep(10);
    const [a] = svc.pendingApprovals();
    expect(a).toMatchObject({ agent: "acct1", session: sid, runId: "run_1", command: "rm -rf /tmp/x", description: "再帰削除" });
    expect(changes).toBeGreaterThan(0);
    const v = await svc.view("acct1", sid);
    expect(v.kind === "chat" && v.approval).toMatchObject({ key: `hperm:${a.id}` });
    expect(v.kind === "chat" && v.working).toBe(false); // 承認待ちは作業中ではない
    const list = await svc.list("acct1");
    expect(list.find((s) => s.id === sid)).toMatchObject({ waiting: true, working: false });
    expect(svc.pendingApprovals(a.createdAt + 300_000)).toEqual([]); // 時間切れで消える
    a.createdAt -= 300_000; // 時間切れのものには答えられない
    await expect(svc.answerApproval(a.id, "once")).rejects.toThrow("もう終わっている");
    approvalGiven?.();
  });

  test("承認待ちに答えると Hermes に choice を返し、ターンが進む", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const sid = await svc.send("acct1", null, "危険なコマンド2");
    for (let i = 0; i < 100 && !svc.pendingApprovals().length; i++) await Bun.sleep(10);
    await svc.answerApproval(svc.pendingApprovals()[0].id, "once");
    // canonical モードの Hermes は3つちょうどを求める（#101）
    expect(approvalBody).toEqual({ choice: "once", request_id: "prm_1", execution_generation: 3 });
    expect(svc.pendingApprovals()).toEqual([]);
    for (let i = 0; i < 100; i++) {
      const v = await svc.view("acct1", sid);
      if (v.kind === "chat" && !v.working) break;
      await Bun.sleep(10);
    }
    const v = await svc.view("acct1", sid);
    expect(v.kind === "chat" && v.working).toBe(false);
  });

  test("ターンが終わったら返事を知らせる", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const got: string[] = [];
    svc.onReply((agent, id, text) => got.push(`${agent}:${id}:${text}`));
    const id = await svc.send("acct1", null, "宿の候補");
    for (let i = 0; i < 50 && !got.length; i++) await Bun.sleep(10);
    expect(got).toEqual([`acct1:${id}:了解、調べます`]);
  });

  test("走っている途中で履歴に発言が載っても、二重に出さない", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const id = await svc.send("acct1", null, "ゆっくり考えて");
    await Bun.sleep(100);
    const mid = await svc.view("acct1", id);
    expect(mid.kind === "chat" && mid.working).toBe(true);
    expect(mid.kind === "chat" && mid.messages.map((m) => m.text)).toEqual(["ゆっくり考えて", "考え中"]);
    for (let i = 0; i < 50; i++) {
      const v = await svc.view("acct1", id);
      if (v.kind === "chat" && !v.working) break;
      await Bun.sleep(20);
    }
    const end = await svc.view("acct1", id);
    expect(end.kind === "chat" && end.messages.map((m) => m.text)).toEqual(["ゆっくり考えて", "考え中"]);
  });

  test("カードから話した相談（札になる発言）も、走っている途中に二重に足さない", async () => {
    const talk = "ゆっくり請求書（相談）\n\nPlasmod のカードについて相談したいです。まだ判断はしていません（カードは残してあります）。";
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const id = await svc.send("acct1", null, talk);
    await Bun.sleep(100);
    const mid = await svc.view("acct1", id);
    expect(mid.kind === "chat" && mid.messages.filter((m) => m.text.startsWith("ゆっくり請求書")).length).toBe(1);
    expect(mid.kind === "chat" && mid.messages[0]).toMatchObject({ notice: true, noticeFrom: "talk" });
  });

  test("Hermes のエージェントにファイルを送る: 仲介が置いたパスを本文に添える。仲介が無ければ断る", async () => {
    const put: string[] = [];
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]), () => {}, () => 0, async (files) => {
      put.push(...files.map((f) => f.name));
      return files.map((f) => `/home/hermes/.hermes/plasmod-inbox/1-${f.name}`);
    });
    const id = await svc.send("acct1", null, "これ読んで", [{ name: "予約.pdf", data: new Uint8Array([1]) }]);
    for (let i = 0; i < 50; i++) {
      const v = await svc.view("acct1", id);
      if (v.kind === "chat" && !v.working) break;
      await Bun.sleep(10);
    }
    expect(put).toEqual(["予約.pdf"]);
    const v = await svc.view("acct1", id);
    // 表示では本文から添付の行を外し、ファイルとして出す
    expect(v.kind === "chat" && v.messages[0]).toMatchObject({ text: "これ読んで", media: [{ name: "1-予約.pdf", kind: "pdf" }] });
    await expect(new SessionService(null, new Map([["acct1", api("acct1")]])).send("acct1", null, "x", [{ name: "a", data: new Uint8Array([1]) }])).rejects.toThrow("仲介");
    // 添付だけでも送れる
    const only = await svc.send("acct1", null, "", [{ name: "b.png", data: new Uint8Array([1]) }]);
    expect(only).toMatch(/^s\d+$/);
  });

  test("Hermes が error イベントで断ったら、送信の失敗として返す。送信中のまま残らず、発言も出さない（#99）", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const got: string[] = [];
    svc.onReply((_a, _i, text) => got.push(text));
    const sid = await svc.send("acct1", null, "はじめ");
    for (let i = 0; i < 50; i++) {
      const v = await svc.view("acct1", sid);
      if (v.kind === "chat" && !v.working) break;
      await Bun.sleep(10);
    }
    got.length = 0;
    await expect(svc.send("acct1", sid, "断られるはず")).rejects.toThrow("permission_denied");
    const v = await svc.view("acct1", sid);
    expect(v.kind === "chat" && v.working).toBe(false);
    expect(v.kind === "chat" && v.messages.map((m) => m.text)).toEqual(["はじめ", "了解、調べます"]);
    expect(got).toEqual([]);
    // 断られたあとも、次は送れる（前のターンが走ったままになっていない）
    await expect(svc.send("acct1", sid, "もう一度")).resolves.toBe(sid);
  });

  test("作業中に送った発言は順番待ちになり、ターンが終わったら順に送られる", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const sid = await svc.send("acct1", null, "道具を使って（1）");
    // 作業中に2つ送る: 断らずに受け付けて、順番待ちとして見せる
    await expect(svc.send("acct1", sid, "道具を使って（2）")).resolves.toBe(sid);
    await expect(svc.send("acct1", sid, "追加でこれも")).resolves.toBe(sid);
    const mid = await svc.view("acct1", sid);
    expect(mid.kind === "chat" && mid.working).toBe(true);
    expect(mid.kind === "chat" && mid.queued).toEqual(["道具を使って（2）", "追加でこれも"]);
    // 1つずつ送られて、最後は空になる
    for (let i = 0; i < 200; i++) {
      const v = await svc.view("acct1", sid);
      if (v.kind === "chat" && !v.working && !v.queued) break;
      await Bun.sleep(10);
    }
    const end = await svc.view("acct1", sid);
    expect(end.kind === "chat" && end.queued).toBeUndefined();
    const users = end.kind === "chat" ? end.messages.filter((m) => m.role === "user").map((m) => m.text) : [];
    expect(users).toEqual(["道具を使って（1）", "道具を使って（2）", "追加でこれも"]);
  });

  test("順番待ちは10件まで。超えたら断る", async () => {
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const sid = await svc.send("acct1", null, "道具を使って（上限）");
    for (let i = 0; i < 10; i++) await svc.send("acct1", sid, `待ち${i}`);
    await expect(svc.send("acct1", sid, "あふれる")).rejects.toThrow("順番待ちがいっぱい");
  });

  test("カンバンなど API 以外で始まったセッションは、送信欄を止める理由を返し、送らずに断る（#99）", async () => {
    sessions.push({ id: "kb1", title: "メール返信", updated_at: 1_700_000_200, source: "kanban" });
    messages.kb1 = [{ role: "user", content: "カードの指示" }];
    const svc = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const list = await svc.list("acct1");
    expect(list.find((s) => s.id === "kb1")?.source).toBe("kanban");
    const v = await svc.view("acct1", "kb1");
    expect(v.kind === "chat" && v.sendBlocked).toContain("カンバンのカード");
    await expect(svc.send("acct1", "kb1", "追加の指示")).rejects.toThrow("カンバンのカード");
    expect(messages.kb1.length).toBe(1);
    // 一覧をまだ取っていなくても、view で始まりを調べる
    const fresh = new SessionService(null, new Map([["acct1", api("acct1")]]));
    const v2 = await fresh.view("acct1", "kb1");
    expect(v2.kind === "chat" && v2.sendBlocked).toBeTruthy();
    // API で始まったものは止めない
    const v3 = await fresh.view("acct1", "s1");
    expect(v3.kind === "chat" && v3.sendBlocked).toBeFalsy();
  });

  test("設定の読み込み: url と key がそろったものだけ", () => {
    const m = parseHermesApi(JSON.stringify({ default: { url: "http://x/", key: "k" }, acct1: { url: "http://x/p/acct1" } }));
    expect([...m.keys()]).toEqual(["default"]);
    expect(m.get("default")!.url).toBe("http://x");
    expect(parseHermesApi("not json").size).toBe(0);
  });

  test("textOf", () => {
    expect(textOf("a")).toBe("a");
    expect(textOf([{ type: "text", text: "a" }, { type: "image_url" }, "b"])).toBe("a\n[image]\nb");
    expect(textOf(null)).toBe("");
  });
});

describe("開発くん（plasmod-bridge）", () => {
  test("一覧・画面・送信・停止を bridge の id 付き要求で行う。エラーも返る", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gh-bridge-"));
    const path = join(dir, "app.sock");
    const seen: Record<string, unknown>[] = [];
    const listener = Bun.listen({
      unix: path,
      socket: {
        open(s) {
          s.write(JSON.stringify({ type: "hello" }) + "\n");
        },
        data(s, chunk) {
          for (const line of new TextDecoder().decode(chunk).split("\n").filter(Boolean)) {
            const m = JSON.parse(line);
            seen.push(m);
            const reply = (o: object) => s.write(JSON.stringify({ type: "result", id: m.id, ...o }) + "\n");
            if (m.type === "list_sessions") reply({ ok: true, sessions: [{ thread: "42", title: "demo", alive: true, working: true, last: 1_700_000_000 }] });
            else if (m.type === "pane") m.thread === "42" ? reply({ ok: true, text: "❯ hi", alive: true, working: false }) : reply({ ok: false, error: "知らないセッション" });
            else if (m.type === "send") reply({ ok: true, thread: m.thread ?? "777" });
            else if (m.type === "stop") reply({ ok: true });
            else reply({ ok: false, error: `知らない操作: ${m.type}` });
          }
        },
      },
    });
    const bridge = new BridgeClient(path);
    bridge.start();
    for (let i = 0; i < 100 && !bridge.connected; i++) await Bun.sleep(10);
    const svc = new SessionService(bridge, new Map());
    expect(svc.agents()).toEqual([{ id: "dev", available: true, runtime: "claude-code" }]);
    expect((await svc.list("dev"))[0]).toMatchObject({ id: "42", working: true, last: 1_700_000_000_000 });
    expect(await svc.view("dev", "42")).toMatchObject({ kind: "terminal", text: "❯ hi", alive: true, working: false });
    await expect(svc.view("dev", "99")).rejects.toThrow("知らないセッション");
    expect(await svc.send("dev", null, "新しく始めて")).toBe("777");
    expect(await svc.send("dev", "42", "続き")).toBe("42");
    await expect(svc.send("dev", "42", "  ")).rejects.toThrow("空");
    await svc.stop("dev", "42");
    await expect(svc.stop("default", "s1")).rejects.toThrow("止められない");
    const ops = seen.map((m) => m.type).filter((t) => t !== "history");
    expect(ops).toEqual(["list_sessions", "pane", "pane", "send", "send", "stop"]);
    expect(seen.filter((m) => m.type === "history").length).toBe(1); // 古い bridge には一度聞いたら、もう聞かない
    const sends = seen.filter((m) => m.type === "send");
    expect(sends[0]).not.toHaveProperty("thread");
    expect(sends[1]).toMatchObject({ thread: "42", text: "続き" });
    bridge.stop();
    listener.stop(true);
  });

  test("bridge につながっていなければすぐエラー", async () => {
    const b = new BridgeClient("/nonexistent");
    await expect(new SessionService(b, new Map()).list("dev")).rejects.toThrow("つながっていない");
  });
});

describe("題名", () => {
  test("メンションや 📱 を外す", async () => {
    const { cleanTitle } = await import("../src/server/sessions");
    expect(cleanTitle("<@1557215487086043266> 今って開発くんと")).toBe("今って開発くんと");
    expect(cleanTitle("📱 Linear の TASK-160 を始めて")).toBe("Linear の TASK-160 を始めて");
    expect(cleanTitle("<@!1> <#2>  ")).toBe("（無題）");
  });
});

describe("エージェントの並びと別名", () => {
  test("プロファイルの順（ハブ・開発くん・デザインくん・経理くん）に並べ、hub1 / acct1 などの別名でも名前が出る", async () => {
    const { config } = await import("../src/server/config");
    const { findProfile } = await import("../src/shared/types");
    const { profileOf } = await import("../src/server/model");
    const order = (id: string) => {
      const p = findProfile(config.profiles, id);
      return p ? config.profiles.indexOf(p) : config.profiles.length;
    };
    const fake = new Map([["acct1", {}], ["hub1", {}], ["design", {}], ["other", {}]]) as never;
    const svc = new SessionService(null, fake, () => {}, order);
    expect(svc.agents().map((a) => a.id)).toEqual(["hub1", "dev", "design", "acct1", "other"]);
    expect(profileOf(config.profiles, "hub1")).toMatchObject({ id: "hub1", name: "ハブ", initial: "ミ" });
    expect(profileOf(config.profiles, "Acct1")).toMatchObject({ name: "経理くん" });
    expect(profileOf(config.profiles, "other").name).toBe("other");
  });
});

describe("前の会話を読む", () => {
  test("Hermes: 最初は最新の500件と目印。上にスクロールしたら100件ずつ。途中で新しい発言が来ても重ならない", async () => {
    messages.s30 = Array.from({ length: 650 }, (_, i) => ({ id: i + 1, role: i % 2 ? "assistant" : "user", content: `m${i + 1}` }) as never);
    const svc = new SessionService(null, new Map([["default", api()]]));
    const v = await svc.view("default", "s30");
    if (v.kind !== "chat") throw new Error("chat のはず");
    expect(v.messages.length).toBe(500);
    expect(v.messages[0].text).toBe("m151");
    expect(v.cursor).toEqual({ before: "151", offset: 500, more: true });
    const p1 = await svc.older("default", "s30", "151", 500);
    expect(p1.messages.map((m) => (m as { text: string }).text)).toEqual(Array.from({ length: 100 }, (_, i) => `m${i + 51}`));
    expect(p1.cursor).toEqual({ before: "51", offset: 600, more: true });
    // 読んでいる間に新しい発言が5件来た（offset が5件ずれる）
    for (let i = 651; i <= 655; i++) messages.s30.push({ id: i, role: "user", content: `m${i}` } as never);
    const p2 = await svc.older("default", "s30", "51", 600);
    expect(p2.messages.map((m) => (m as { text: string }).text)).toEqual(Array.from({ length: 50 }, (_, i) => `m${i + 1}`));
    expect(p2.cursor.more).toBe(false);
  });

  test("開発くん: 最初は最新の60件。前は bridge の記録（最新の500件まで）から100件ずつ", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gh-bridge-"));
    const path = join(dir, "app.sock");
    const all = Array.from({ length: 130 }, (_, i) => ({ id: String(i + 1), author: i % 2 ? "dev" : "owner", content: `c${i + 1}`, attachments: [], at: i + 1 }));
    const listener = Bun.listen({
      unix: path,
      socket: {
        open(s) {
          s.write(JSON.stringify({ type: "hello" }) + "\n");
        },
        data(s, chunk) {
          for (const line of new TextDecoder().decode(chunk).split("\n").filter(Boolean)) {
            const m = JSON.parse(line);
            const reply = (o: object) => s.write(JSON.stringify({ type: "result", id: m.id, ok: true, ...o }) + "\n");
            if (m.type === "pane") reply({ text: "", alive: true, working: false });
            else if (m.type === "history") reply({ messages: all.slice(-m.limit) });
          }
        },
      },
    });
    const bridge = new BridgeClient(path);
    bridge.start();
    for (let i = 0; i < 100 && !bridge.connected; i++) await Bun.sleep(10);
    const svc = new SessionService(bridge, new Map());
    const v = await svc.view("dev", "7");
    expect(v.kind === "terminal" && [v.messages?.length, v.messages?.[0].content, v.cursor]).toEqual([60, "c71", { before: "71", more: true }]);
    const p = await svc.older("dev", "7", "71");
    expect(p.messages.map((m) => (m as { content: string }).content)).toEqual(Array.from({ length: 70 }, (_, i) => `c${i + 1}`));
    expect(p.cursor).toEqual({ before: "1", more: false });
    listener.stop(true);
  });
});

describe("開発くんの会話（history と chat）", () => {
  test("最初に履歴を取り、あとは流れてくる発言を足す。古い bridge なら画面だけ", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gh-bridge-"));
    const path = join(dir, "app.sock");
    let sock: { write(s: string): void } | null = null;
    let historyCalls = 0;
    const listener = Bun.listen({
      unix: path,
      socket: {
        open(s) {
          sock = s;
          s.write(JSON.stringify({ type: "hello" }) + "\n");
        },
        data(s, chunk) {
          for (const line of new TextDecoder().decode(chunk).split("\n").filter(Boolean)) {
            const m = JSON.parse(line);
            const reply = (o: object) => s.write(JSON.stringify({ type: "result", id: m.id, ...o }) + "\n");
            if (m.type === "pane") reply({ ok: true, text: "● Bash(ls)\n  ⎿  a\n✻ Thinking… (3s)", alive: true, working: true });
            else if (m.type === "history" && m.thread === "42") {
              historyCalls++;
              reply({ ok: true, messages: [{ id: "1", author: "owner", content: "お願い", attachments: [], at: 1 }, { id: "2", author: "dev", content: "了解", attachments: [], at: 2 }] });
            } else reply({ ok: false, error: "知らない操作: history" });
          }
        },
      },
    });
    const bridge = new BridgeClient(path);
    bridge.start();
    for (let i = 0; i < 100 && !bridge.connected; i++) await Bun.sleep(10);
    const svc = new SessionService(bridge, new Map());
    const v1 = await svc.view("dev", "42");
    expect(v1.kind === "terminal" && v1.messages?.map((m) => m.content)).toEqual(["お願い", "了解"]);
    sock!.write(JSON.stringify({ type: "chat", thread: "42", message: { id: "3", author: "dev", content: "できたよ", attachments: ["a.png"], at: 3 } }) + "\n");
    sock!.write(JSON.stringify({ type: "chat", thread: "42", message: { id: "3", author: "dev", content: "できたよ", attachments: [], at: 3 } }) + "\n");
    await Bun.sleep(30);
    const v2 = await svc.view("dev", "42");
    expect(v2.kind === "terminal" && v2.messages?.map((m) => [m.author, m.content, m.attachments])).toEqual([
      ["owner", "お願い", []], ["dev", "了解", []], ["dev", "できたよ", ["a.png"]],
    ]);
    expect(historyCalls).toBe(1);
    // 古い bridge（history が無い）: 会話は無しで、画面だけ
    const v3 = await svc.view("dev", "43");
    expect(v3.kind === "terminal" && v3.messages).toBeUndefined();
    expect(v3.kind === "terminal" && v3.chatError).toContain("知らない操作");
    bridge.stop();
    listener.stop(true);
  });
});

describe("動かす仕組み", () => {
  test("Claude Code なしでも Hermes だけで動き、止められないものは断る", async () => {
    const svc = new SessionService(null, new Map(), () => {}, () => 0, null, () => false);
    expect(svc.agents()).toEqual([]);
    // Claude Code を入れていなければ dev も Hermes のプロファイルとして探す（#28）
    await expect(svc.list("dev")).rejects.toThrow("つながっていない");
    await expect(svc.stop("default", "1")).rejects.toThrow("止められない");
    await expect(svc.list("default")).rejects.toThrow("つながっていない");
  });

  test("Hermes に dev があるとき、Claude Code の有無で一覧と行き先を分ける（#28）", () => {
    const off = new SessionService(null, new Map([["dev", api("dev")]]), () => {}, () => 0, null, () => false);
    expect(off.agents()).toEqual([{ id: "dev", available: true, runtime: "hermes" }]);
    const on = new SessionService(null, new Map([["dev", api("dev")]]), () => {}, () => 0, null, () => true);
    expect(on.agents()).toEqual([{ id: "dev", available: false, runtime: "claude-code" }]);
  });

  test("できることの表は、仕組みごとに引ける", async () => {
    const { capsOfAgent, RUNTIME_CAPS, runtimeOf } = await import("../src/shared/types");
    expect(capsOfAgent("dev")).toBe(RUNTIME_CAPS["claude-code"]);
    expect(capsOfAgent("acct").stop).toBe(false);
    // Hermes の dev（#28）
    expect(capsOfAgent("dev", "hermes")).toBe(RUNTIME_CAPS.hermes);
    expect(runtimeOf(undefined)).toBe("hermes");
  });
});

describe("承認の返事の本文（#101）", () => {
  test("届いた request_id・execution_generation をそのまま付ける。無ければ choice だけ（旧モード）", () => {
    expect(buildApprovalBody("deny", "prm_2", 0)).toEqual({ choice: "deny", request_id: "prm_2", execution_generation: 0 });
    expect(buildApprovalBody("once")).toEqual({ choice: "once" });
  });
});
