import { describe, expect, test } from "bun:test";
import type { SessionView } from "../src/shared/types";
import { awaitingReply, isDelivered, type Outgoing, SENT_GRACE_MS } from "../src/web/outbox";

const out = (p: Partial<Outgoing> = {}): Outgoing => ({ key: "k", agent: "dev", sid: "42", text: "進めて", files: [], at: 1_000_000, status: "sent", ...p });
const terminal = (content: string, at: number): SessionView => ({
  kind: "terminal", text: "", alive: true, working: false,
  messages: [{ id: "1", author: "owner", content, attachments: [], at }],
});

describe("順番待ちの発言", () => {
  test("送れて順番待ちに入ったら、送信中の吹き出しは引っ込める（順番待ちとして出るので二重にしない）", () => {
    const chat = (queued?: string[]): SessionView => ({ kind: "chat", messages: [{ role: "user", text: "前の話" }], alive: true, working: true, ...(queued ? { queued } : {}) });
    const o = out({ at: Date.now() });
    expect(isDelivered(o, chat(["進めて"]))).toBe(true);
    expect(isDelivered(o, chat())).toBe(false);
  });
});

describe("カードから話した相談（中央の札）と送信中の吹き出し", () => {
  const talk = "請求書（相談）\n\nPlasmod のカードについて相談したいです。";
  const view = (): SessionView => ({ kind: "chat", messages: [{ role: "user", text: talk, notice: true, noticeFrom: "talk" }], alive: true, working: true });
  test("履歴に札として載ったら、同じ発言の吹き出しは引っ込める（二重に出さない）", () => {
    expect(isDelivered(out({ text: talk, status: "sending", at: Date.now() }), view())).toBe(true);
    expect(isDelivered(out({ text: talk, status: "sent", at: Date.now() }), view())).toBe(true);
  });
  test("カンバンなどの通知は本人の発言として数えない", () => {
    const v: SessionView = { kind: "chat", messages: [{ role: "user", text: talk, notice: true, noticeFrom: "kanban" }], alive: true, working: true };
    expect(isDelivered(out({ text: talk, status: "sending", at: Date.now() }), v)).toBe(false);
  });
});

describe("送信中の吹き出し（二重表示の判定）", () => {
  // ChatMessage.at はミリ秒（sessions.ts の toChat で直している）
  test("失敗は常に出し続ける。送信中でも、送り始めより後に同じ発言が記録されたら引っ込める", () => {
    expect(isDelivered(out({ status: "failed" }), terminal("進めて", 1_000_500))).toBe(false);
    expect(isDelivered(out({ status: "sending" }), terminal("進めて", 1_000_500))).toBe(true);
    expect(isDelivered(out({ status: "sending" }), terminal("別の話", 1_000_500))).toBe(false);
    // 前に同じ文を送っていても、それでは引っ込めない
    expect(isDelivered(out({ status: "sending" }), terminal("進めて", 900_000))).toBe(false);
  });

  test("開発くん: 履歴に同じ発言が載ったら引っ込める。載るまでは出す", () => {
    expect(isDelivered(out(), terminal("別の話", 1_000_500), 1_005_000)).toBe(false);
    expect(isDelivered(out(), terminal("進めて", 1_000_500), 1_005_000)).toBe(true);
    expect(isDelivered(out(), null, 1_005_000)).toBe(false);
  });

  test("古い同文の発言では引っ込めない", () => {
    expect(isDelivered(out({ at: 10_000_000 }), terminal("進めて", 100_000), 10_005_000)).toBe(false);
  });

  test("Hermes: 添付のパスが後ろに付いても一致する。送信中は最後の自分の発言だけを見る", () => {
    const v: SessionView = { kind: "chat", alive: true, working: false, messages: [{ role: "user", text: "進めて\n\n[添付ファイル]\n/x/a.pdf" }] };
    expect(isDelivered(out({ agent: "default" }), v, 1_005_000)).toBe(true);
    expect(isDelivered(out({ agent: "default", status: "sending" }), v, 1_005_000)).toBe(true);
    const older: SessionView = { ...v, messages: [{ role: "user", text: "進めて" }, { role: "assistant", text: "了解" }, { role: "user", text: "別の話" }] };
    expect(isDelivered(out({ agent: "default", status: "sending" }), older, 1_005_000)).toBe(false);
  });

  test("いつまでも載らなくても、猶予を過ぎたら出さない（出しっぱなしを防ぐ）", () => {
    expect(isDelivered(out(), null, 1_000_000 + SENT_GRACE_MS + 1)).toBe(true);
  });
});

describe("送ってから返事が来るまでの「考えています…」", () => {
  const now = 1_003_000;
  const chat = (messages: { role: "user" | "assistant"; text: string; notice?: boolean }[], p: object = {}): SessionView => ({ kind: "chat", alive: true, working: false, messages, ...p });

  test("送信中・失敗・送っていないときは出さない（送信中は吹き出しの「送っています…」が出ている）", () => {
    expect(awaitingReply([], null, now)).toBe(false);
    expect(awaitingReply([out({ status: "sending" })], null, now)).toBe(false);
    expect(awaitingReply([out({ status: "failed" })], null, now)).toBe(false);
  });

  test("送り終えて、まだ履歴に載っていない・最後が自分の発言なら出す", () => {
    const o = out({ agent: "default" });
    expect(awaitingReply([o], null, now)).toBe(true);
    expect(awaitingReply([o], chat([{ role: "assistant", text: "前の返事" }]), now)).toBe(true);
    expect(awaitingReply([o], chat([{ role: "user", text: "進めて" }]), now)).toBe(true);
    expect(awaitingReply([o], chat([{ role: "user", text: "進めて" }, { role: "assistant", text: "通知", notice: true }]), now)).toBe(true);
    expect(awaitingReply([out()], terminal("進めて", 1_000_500), now)).toBe(true);
  });

  test("返事が来た・承認待ち・エラー・猶予切れなら出さない", () => {
    const o = out({ agent: "default" });
    expect(awaitingReply([o], chat([{ role: "user", text: "進めて" }, { role: "assistant", text: "了解" }]), now)).toBe(false);
    expect(awaitingReply([o], chat([{ role: "user", text: "進めて" }], { error: "落ちた" }), now)).toBe(false);
    expect(awaitingReply([o], chat([{ role: "user", text: "進めて" }], { approval: { key: "a", title: "t", body: "" } }), now)).toBe(false);
    expect(awaitingReply([o], null, 1_000_000 + SENT_GRACE_MS + 1)).toBe(false);
    const replied: SessionView = { kind: "terminal", text: "", alive: true, working: false, messages: [{ id: "1", author: "owner", content: "進めて", attachments: [], at: 1_000_500 }, { id: "2", author: "dev", content: "了解", attachments: [], at: 1_001_000 }] };
    expect(awaitingReply([out()], replied, now)).toBe(false);
  });
});
