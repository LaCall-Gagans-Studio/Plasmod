import { beforeEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/server/app";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { FixtureSource } from "../src/server/kanban";
import { Notifier } from "../src/server/notify";
import { NotifyFeed } from "../src/server/notify-feed";
import { Store } from "../src/server/store";
import { BUBBLE_MAX, currentBubbles, dismissAllBubbles, dismissBubble, dismissSession, hrefOf, previewOf, pushReply, resetBubbles, setPanelSession, setScreenHash, sessionOfHash, viewingPath, swipeOutcome, dragOffset, syncApprovals } from "../src/web/reply-bubbles";

const ev = (agent: string, session: string, text = "終わりました", at = 1) => ({ agent, session, text, at });

describe("返事バブルの本文", () => {
  test("Markdown の印・コードの囲み・空行を外し、2行ぶんを1行にまとめる", () => {
    expect(previewOf("## 結果\n\n- **完了**しました\n```\nrm -rf /\n```\n[PR](https://x.y/1) を見て")).toBe("結果 完了しました PR を見て");
  });
  test("長いものは切って … を付ける・空は空", () => {
    expect(previewOf("あ".repeat(300))).toHaveLength(120);
    expect(previewOf("あ".repeat(300)).endsWith("…")).toBe(true);
    expect(previewOf("  \n```\nx\n```\n")).toBe("");
  });
});

describe("返事バブルの積み方", () => {
  beforeEach(() => resetBubbles());

  test("トップ画面の小窓で開いているセッションの返事は積まない。閉じれば積む。開いたら残っていたバブルも流す", () => {
    pushReply(ev("reki", "a", "先に届いた"), "#/");
    expect(currentBubbles().length).toBe(1);
    setPanelSession({ agent: "reki", id: "a" });
    expect(currentBubbles().length).toBe(0);
    expect(pushReply(ev("reki", "a", "見ている最中"), "#/")).toBeNull();
    expect(pushReply(ev("reki", "other", "別のセッション"), "#/")).not.toBeNull();
    setPanelSession(null);
    expect(pushReply(ev("reki", "a", "閉じたあと"), "#/")).not.toBeNull();
  });

  test("APK に知らせる「見ているセッション」: 全画面・バブルの窓はその hash、トップ画面なら小窓のセッション", () => {
    expect(viewingPath("#/session/reki/a%2Fb", { agent: "mica", id: "x" })).toBe("#/session/reki/a%2Fb");
    expect(viewingPath("#/bubble/reki/a", null)).toBe("#/bubble/reki/a");
    expect(viewingPath("#/", { agent: "reki", id: "a/b" })).toBe("#/session/reki/a%2Fb");
    expect(viewingPath("#/memos", null)).toBe("#/memos");
  });

  test("APK の橋: 小窓で開くと viewing と seenSession を呼ぶ。バブルの窓では PlasmodBubble に知らせる", () => {
    const calls: string[] = [];
    const w = globalThis as unknown as { window?: unknown; PlasmodNative?: unknown; PlasmodBubble?: unknown };
    const had = "window" in w;
    w.window = globalThis;
    w.PlasmodNative = { viewing: (p: string) => calls.push(`app:${p}`), seenSession: (p: string) => calls.push(`seen:${p}`) };
    w.PlasmodBubble = { viewing: (p: string) => calls.push(`bubble:${p}`) };
    try {
      setScreenHash("#/");
      setPanelSession({ agent: "reki", id: "a" });
      expect(calls).toEqual(["app:#/", "app:#/session/reki/a", "seen:#/session/reki/a"]);
      calls.length = 0;
      setPanelSession(null);
      setScreenHash("#/bubble/reki/b");
      expect(calls).toEqual(["app:#/", "bubble:#/bubble/reki/b"]);
    } finally {
      delete w.PlasmodNative;
      delete w.PlasmodBubble;
      if (!had) delete w.window;
    }
  });

  test("最新が先頭。同じセッションは1枚に差し替わって先頭へ", () => {
    pushReply(ev("reki", "a", "一つ目"), "#/");
    pushReply(ev("mica", "b", "二つ目"), "#/");
    expect(currentBubbles().map((b) => b.key)).toEqual(["mica:b", "reki:a"]);
    pushReply(ev("reki", "a", "続き"), "#/");
    expect(currentBubbles().map((b) => [b.key, b.text])).toEqual([["reki:a", "続き"], ["mica:b", "二つ目"]]);
  });

  test("いま開いているセッションの返事・本文が空の返事は積まない", () => {
    expect(pushReply(ev("reki", "a b"), "#/session/reki/a%20b")).toBeNull();
    expect(pushReply(ev("reki", "a"), "#/session/reki/other")).not.toBeNull();
    expect(pushReply(ev("mica", "z", "```\n```"), "#/")).toBeNull();
    expect(currentBubbles()).toHaveLength(1);
  });

  test("上限を超えた古いものは捨てる。流す・セッションを開いたら消える", () => {
    for (let i = 0; i < BUBBLE_MAX + 3; i++) pushReply(ev("reki", `s${i}`), "#/");
    expect(currentBubbles()).toHaveLength(BUBBLE_MAX);
    expect(currentBubbles()[0].session).toBe(`s${BUBBLE_MAX + 2}`);
    dismissBubble(`reki:s${BUBBLE_MAX + 2}`);
    dismissSession("reki", `s${BUBBLE_MAX + 1}`);
    expect(currentBubbles()).toHaveLength(BUBBLE_MAX - 2);
    dismissAllBubbles();
    expect(currentBubbles()).toHaveLength(0);
  });

  test("開き先と hash の読み", () => {
    expect(hrefOf({ agent: "reki", session: "a/b" })).toBe("#/session/reki/a%2Fb");
    expect(sessionOfHash("#/session/reki/a%2Fb")).toEqual({ agent: "reki", id: "a/b" });
    expect(sessionOfHash("#/memos")).toBeNull();
  });
});

describe("スワイプの判定", () => {
  test("遠くまで、または短くても勢いがあれば流す。動かなければ開く。中途半端なら戻る", () => {
    expect(swipeOutcome(4, -80, 400)).toBe("dismiss");
    expect(swipeOutcome(2, -40, 60)).toBe("dismiss");
    expect(swipeOutcome(2, -40, 900)).toBe("back");
    expect(swipeOutcome(2, 2, 120)).toBe("open");
    expect(swipeOutcome(2, 2, 2000)).toBe("back");
    expect(swipeOutcome(0, 80, 100)).toBe("back");
  });
  test("右へのなぞり（以前の流し方）や、ほぼ横のなぞりでは流さない", () => {
    expect(swipeOutcome(120, 4, 400)).toBe("back");
    expect(swipeOutcome(120, -20, 400)).toBe("back");
    expect(swipeOutcome(30, -70, 300)).toBe("dismiss");
  });
  test("下へは引っぱるほど重い", () => {
    expect(dragOffset(-100)).toBe(-100);
    expect(dragOffset(100)).toBeLessThan(30);
    expect(dragOffset(400)).toBeLessThan(50);
  });
});

describe("返事の知らせ（サーバー）", () => {
  test("Notifier.reply は agent と session を持つ", () => {
    const store = new Store(":memory:");
    const feed = new NotifyFeed(store.db);
    new Notifier(config, store, feed).reply("reki", "s/1", "了解");
    const [e] = feed.since(0);
    expect(e).toMatchObject({ kind: "reply", agent: "reki", session: "s/1" });
  });

  test("/api/stream に reply イベントが流れる", async () => {
    const store = new Store(":memory:");
    const feed = new NotifyFeed(store.db);
    const cfg = { ...config, devNoAuth: true };
    const app = createApp(cfg, new Hub(cfg, new FixtureSource(config.fixturePath), store, null, null), store, ".", { feed });
    const ac = new AbortController();
    const res = await app.request("/api/stream", { signal: ac.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let got = "";
    const read = async (until: RegExp) => {
      while (!until.test(got)) {
        const r = await Promise.race([reader.read(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("時間切れ: " + got.slice(0, 200))), 3000))]);
        if (r.done) break;
        got += dec.decode(r.value);
      }
    };
    await read(/event: snapshot/);
    new Notifier(config, store, feed).reply("reki", "s1", "できました");
    await read(/event: reply/);
    ac.abort();
    expect(got).toContain("event: reply");
    expect(got).toContain(JSON.stringify({ agent: "reki", session: "s1", text: "できました", at: JSON.parse(got.split("event: reply\ndata: ")[1].split("\n")[0]).at }));
  });
});

describe("承認依頼の知らせ", () => {
  beforeEach(() => resetBubbles());
  const perm = (key: string, agent: string, session?: string) => ({ key, kind: "permission" as const, agent, session, title: "承認が必要: rm を実行", body: "", statusLabel: "承認", createdAt: 5, options: [] });

  test("セッションの分かる承認カードを積む。同じものは二度積まず、流したものも戻さない。答えて無くなれば消える", () => {
    syncApprovals([perm("hperm:1", "reki", "s1"), perm("perm:x", "dev"), { ...perm("task:1", "reki", "s1"), kind: "blocked" as const }], "#/");
    expect(currentBubbles().map((b) => [b.key, b.approval, b.text])).toEqual([["approval:hperm:1", true, "承認が必要: rm を実行"]]);
    expect(hrefOf(currentBubbles()[0])).toBe("#/session/reki/s1");
    syncApprovals([perm("hperm:1", "reki", "s1")], "#/");
    expect(currentBubbles().length).toBe(1);
    dismissBubble("approval:hperm:1");
    syncApprovals([perm("hperm:1", "reki", "s1")], "#/");
    expect(currentBubbles().length).toBe(0);
    syncApprovals([perm("hperm:2", "reki", "s1")], "#/");
    expect(currentBubbles().length).toBe(1);
    syncApprovals([], "#/");
    expect(currentBubbles().length).toBe(0);
  });

  test("見ているセッションの承認は積まない。そのセッションを開くと、返事も承認も消える", () => {
    syncApprovals([perm("hperm:1", "reki", "s1")], "#/session/reki/s1");
    expect(currentBubbles().length).toBe(0);
    pushReply(ev("reki", "s2"), "#/");
    syncApprovals([perm("hperm:1", "reki", "s1"), perm("hperm:3", "reki", "s2")], "#/");
    expect(currentBubbles().map((b) => b.key)).toEqual(["approval:hperm:3", "reki:s2"]);
    dismissSession("reki", "s2");
    expect(currentBubbles().length).toBe(0);
  });
});
