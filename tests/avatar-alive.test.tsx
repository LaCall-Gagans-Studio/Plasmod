import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentProfile } from "../src/shared/types";
import { SendTo, isAgentTarget } from "../src/web/SendTo";
import { Avatar, aliveTiming } from "../src/web/ui";

const reki = { id: "reki", name: "レキ", initial: "レ", color: "#123456" } as AgentProfile;
const me = { id: "me", name: "とうま", initial: "と", color: "#fff" } as AgentProfile;

describe("アイコンの息づかい", () => {
  test("周期は人ごとに決まっていて、同じ id なら同じ。範囲内に収まる", () => {
    expect(aliveTiming("reki")).toEqual(aliveTiming("reki"));
    expect(aliveTiming("reki")).not.toEqual(aliveTiming("mica"));
    for (const id of ["reki", "mica", "acct", "design", "tsumugi", "x"]) {
      const t = aliveTiming(id);
      expect(t.duration).toBeGreaterThanOrEqual(4200);
      expect(t.duration).toBeLessThan(6600);
      expect(t.delay).toBeLessThanOrEqual(0);
    }
  });

  test("大きいアイコンだけ息をする。小さいもの・自分は動かない。alive で上書きできる", () => {
    expect(renderToStaticMarkup(<Avatar p={reki} size={64} />)).toContain("gh-breathe-av");
    expect(renderToStaticMarkup(<Avatar p={reki} size={22} />)).not.toContain("gh-breathe-av");
    expect(renderToStaticMarkup(<Avatar p={me} size={64} />)).not.toContain("gh-breathe-av");
    expect(renderToStaticMarkup(<Avatar p={reki} size={22} alive />)).toContain("gh-breathe-av");
    expect(renderToStaticMarkup(<Avatar p={reki} size={64} alive={false} />)).not.toContain("gh-breathe-av");
  });

  test("nod が付いたときだけうなずく", () => {
    expect(renderToStaticMarkup(<Avatar p={reki} size={28} />)).not.toContain("gh-nod");
    expect(renderToStaticMarkup(<Avatar p={reki} size={28} nod={1} />)).toContain("gh-nod");
  });
});

describe("宛先の表示", () => {
  test("宛先の名前を「〇〇へ」で出す。送る前は飛ぶ吹き出しが無く、送ったら出る", () => {
    const before = renderToStaticMarkup(<SendTo p={reki} />);
    expect(before).toContain("レキへ");
    expect(before).not.toContain("gh-fly");
    const after = renderToStaticMarkup(<SendTo p={reki} pulse={1} />);
    expect(after).toContain("gh-fly");
    expect(after).toContain("gh-nod");
  });

  test("エージェントだけが宛先になる", () => {
    expect(isAgentTarget("reki")).toBe(true);
    for (const x of ["owner", "me", "unassigned", "", null, undefined]) expect(isAgentTarget(x)).toBe(false);
  });
});
