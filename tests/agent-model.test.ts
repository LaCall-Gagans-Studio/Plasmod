import { describe, expect, test } from "bun:test";
import { agentModel } from "../src/web/session-data";
import type { ModelEntry } from "../src/shared/types";

const entries: ModelEntry[] = [
  { key: "dev:chat", name: "つむぎ（会話）", current: "claude · opus", choices: [], effort: { current: "high", choices: ["low", "high"] } },
  { key: "dev:worker", name: "つむぎ（カンバン）", current: "claude · sonnet", choices: [] },
  { key: "hermes:reki", name: "レキ", current: "claude-subscription-directsdk · opus", choices: [], effort: { current: null, choices: ["low"] } },
  { key: "hermes:mica", name: "Mica", current: "openrouter · deepseek/deepseek-v4.1-flash", choices: [], effort: { current: "low", choices: ["low"] } },
  { key: "hermes:broken", name: "x", current: "?", choices: [] },
];

describe("新しいセッションのモデル表示", () => {
  test("Claude Code は会話のモデルと effort", () => {
    expect(agentModel(entries, "dev")).toEqual({ model: "opus", provider: "claude", effort: "high" });
  });
  test("Hermes はプロファイルのモデル。effort が既定なら null", () => {
    expect(agentModel(entries, "reki")).toEqual({ model: "opus", provider: "claude-subscription-directsdk", effort: null });
    expect(agentModel(entries, "mica")).toEqual({ model: "deepseek/deepseek-v4.1-flash", provider: "openrouter", effort: "low" });
  });
  test("無い・読めないときは出さない", () => {
    expect(agentModel(entries, "broken")).toBeNull();
    expect(agentModel(entries, "nobody")).toBeNull();
  });
});
