import { describe, expect, test } from "bun:test";
import { offlineAgents, type AgentProfile } from "../src/shared/types";

const p = (id: string, aliases?: string[]): AgentProfile => ({ id, name: id, initial: id[0]!, color: "#000000", ...(aliases ? { aliases } : {}) });

describe("offlineAgents", () => {
  test("つながっていないプロファイルは未接続", () => {
    expect(offlineAgents([p("default"), p("reki")], ["default"]).map((n) => n.id)).toEqual(["reki"]);
  });

  test("つながっているエージェントの別名（カンバンの担当名）は未接続にしない", () => {
    const nodes = [p("dev", ["tsumugi"]), p("tsumugi", ["tsumugi"]), p("default")];
    expect(offlineAgents(nodes, ["dev", "default"]).map((n) => n.id)).toEqual([]);
  });

  test("別名の持ち主がつながっていなければ、別名も未接続のまま", () => {
    const nodes = [p("dev", ["tsumugi"]), p("tsumugi", ["tsumugi"])];
    expect(offlineAgents(nodes, []).map((n) => n.id)).toEqual(["dev", "tsumugi"]);
  });

  test("大文字小文字は区別しない", () => {
    expect(offlineAgents([p("dev", ["Tsumugi"]), p("tsumugi")], ["DEV"]).map((n) => n.id)).toEqual([]);
  });
});
