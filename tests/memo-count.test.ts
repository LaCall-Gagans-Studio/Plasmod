import { describe, expect, test } from "bun:test";
import { countLabel, countOf, countWords } from "../src/web/memo-count";

describe("メモの文字数・単語数", () => {
  test("文字数は絵文字などを1つと数え、空白・改行なしは除く", () => {
    expect(countOf("chars", "あい😀\nう")).toBe(5);
    expect(countOf("nospace", "あい 😀\nう")).toBe(4);
    expect(countOf("chars", "")).toBe(0);
  });
  test("単語数: 英語は空白区切り、日本語は区切って数える、記号だけは数えない", () => {
    expect(countWords("hello big world")).toBe(3);
    expect(countWords("  ")).toBe(0);
    expect(countWords("# - ,")).toBe(0);
    expect(countWords("今日は天気がいい")).toBeGreaterThan(1);
  });
  test("行数と読む時間の目安（中身があれば最低1分）", () => {
    expect(countOf("lines", "")).toBe(0);
    expect(countOf("lines", "a\nb\n")).toBe(3);
    expect(countOf("read", "あ")).toBe(1);
    expect(countOf("read", "あ".repeat(1000))).toBe(2);
    expect(countOf("read", " \n")).toBe(0);
  });
  test("表示は単位つき（桁区切りあり）", () => {
    expect(countLabel("chars", "あ".repeat(1234))).toBe("1,234 文字");
    expect(countLabel("read", "あ".repeat(1000))).toBe("約 2 分");
  });
});
