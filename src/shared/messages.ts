import type { HermesMessage } from "./types";

/**
 * カードから「〇〇と話す」で送る最初の発言（web の talkText）か。画面で中央の札にするための見分け。
 * サーバー（履歴に印を付ける）と画面（送信中の吹き出しを最初から札で出す）で同じ判定を使う
 */
export function isTalkText(text: string): boolean {
  const first = text.split("\n", 1)[0] ?? "";
  return first.endsWith("（相談）") && text.includes("Plasmod のカードについて相談したいです。");
}

/**
 * 本人の発言か。通知（notice）は本人の発言ではないが、カードの「〇〇と話す」で本人が送った相談の最初の発言（noticeFrom=talk）は
 * 画面では中央の札になっていても、本人が送ったもの。送信中の吹き出しとの突き合わせ・履歴に載ったかの判定では本人の発言として数える
 * （数えないと、載っているのに吹き出しが残って札と二重に出る）
 */
export function isOwnMessage(m: HermesMessage): boolean {
  return m.role === "user" && (!m.notice || m.noticeFrom === "talk");
}
