import { describe, expect, test } from "bun:test";
import { outgoingIsTalk } from "../src/web/session-data";
import { talkText } from "../src/web/CardView";
import { isTalkText } from "../src/server/sessions";
import { isTalkText as sharedIsTalkText } from "../src/shared/messages";
import type { Card, SessionView } from "../src/shared/types";

// カードから飛んだ直後（履歴に載る前）の送信中の発言も、載った後と同じ「相談の札」で出す
describe("送信中の相談の発言を最初から札にする", () => {
  const card = { key: "apptask:3", kind: "reply", agent: "default", title: "田中商事 請求書の件", body: "10/31 払い", statusLabel: "返信の要否", createdAt: 1, options: [] } as unknown as Card;
  const text = talkText(card, "払っていい？");
  const chat = { kind: "chat", messages: [] } as unknown as SessionView;
  const terminal = { kind: "terminal", text: "", alive: true } as unknown as SessionView;

  test("サーバーと画面で同じ判定を使う", () => {
    expect(isTalkText).toBe(sharedIsTalkText);
    expect(isTalkText(text)).toBe(true);
  });

  test("Hermes の会話では、まだセッションが無くても（view=null）札にする", () => {
    expect(outgoingIsTalk(text, null, "default")).toBe(true);
    expect(outgoingIsTalk(text, null, "default", "hermes")).toBe(true);
    expect(outgoingIsTalk(text, chat, "default")).toBe(true);
  });

  test("Claude Code の会話は、載った後も吹き出しなので札にしない", () => {
    expect(outgoingIsTalk(text, null, "dev", "claude-code")).toBe(false);
    expect(outgoingIsTalk(text, terminal, "default")).toBe(false);
  });

  test("ふつうの発言は吹き出しのまま", () => {
    expect(outgoingIsTalk("こんにちは", null, "default")).toBe(false);
    expect(outgoingIsTalk("見積の件（相談）\nよろしく", chat, "default")).toBe(false);
  });
});
