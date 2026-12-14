// 着せ替え: エージェントが顔の画像を何枚も持ち、設定で切り替えられる
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { FixtureSource } from "../src/server/kanban";
import { mergeProfiles, ProfileRegistry, WARDROBE_MAX, wardrobeAdd, wardrobeOf, wardrobeRemove } from "../src/server/profiles";
import { Store } from "../src/server/store";
import type { AgentProfile } from "../src/shared/types";
import { wardrobeList } from "../src/web/AgentSquad";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe("着せ替えの一覧（純関数）", () => {
  test("着せ替えより前に保存した顔（avatar だけ）も1枚に数える。重複しない", () => {
    expect(wardrobeOf(undefined)).toEqual([]);
    expect(wardrobeOf({ avatar: "/a.png" })).toEqual(["/a.png"]);
    expect(wardrobeOf({ avatar: "/a.png", avatars: ["/b.png", "/a.png"] })).toEqual(["/b.png", "/a.png"]);
    expect(wardrobeOf({ avatar: null, avatars: ["/b.png", "/b.png"] })).toEqual(["/b.png"]);
  });

  test("足すと今の顔を残して、新しい顔に着替える。上限を超えたら今の顔以外の古いものから外す", () => {
    expect(wardrobeAdd({ avatar: "/a.png" }, "/b.png")).toEqual({ avatar: "/b.png", avatars: ["/a.png", "/b.png"] });
    const full = Array.from({ length: WARDROBE_MAX }, (_, i) => `/${i}.png`);
    const r = wardrobeAdd({ avatar: "/0.png", avatars: full }, "/new.png");
    expect(r.avatars.length).toBe(WARDROBE_MAX);
    expect(r.avatars.at(-1)).toBe("/new.png");
    expect(r.avatars).not.toContain("/0.png");
  });

  test("外す: 今の顔を外したら頭文字の丸（null）。ほかを外しても今の顔はそのまま", () => {
    expect(wardrobeRemove({ avatar: "/a.png", avatars: ["/a.png", "/b.png"] }, "/a.png")).toEqual({ avatar: null, avatars: ["/b.png"] });
    expect(wardrobeRemove({ avatar: "/a.png", avatars: ["/a.png", "/b.png"] }, "/b.png")).toEqual({ avatar: "/a.png", avatars: ["/a.png"] });
  });

  test("一覧に載せる。設定ファイルで決めた顔（上書きなし・顔だけ上書き前）も1枚に数える", () => {
    const base = { id: "a", name: "A", initial: "A", color: "#111111", avatar: "/cfg.png" };
    const [p] = mergeProfiles([base], [], [{ id: "a", avatars: ["/x.png"] }], false);
    expect(p.avatar).toBe("/cfg.png");
    expect(p.avatars).toEqual(["/cfg.png", "/x.png"]);
    const [q] = mergeProfiles([base], [], [{ id: "a", avatar: null, avatars: ["/x.png"] }], false);
    expect(q.avatar).toBeUndefined();
    expect(q.avatars).toEqual(["/x.png"]);
  });

  test("画面: サーバーが一覧を返さない古い版でも、今の顔は並ぶ", () => {
    expect(wardrobeList({ avatar: "/a.png" })).toEqual(["/a.png"]);
    expect(wardrobeList({ avatar: "/a.png", avatars: ["/a.png", "/b.png"] })).toEqual(["/a.png", "/b.png"]);
    expect(wardrobeList({})).toEqual([]);
  });
});

describe("着せ替え（API）", () => {
  const setup = () => {
    const store = new Store(":memory:");
    const target: AgentProfile[] = [{ id: "default", name: "A", initial: "A", color: "#8FB8FF" }];
    const registry = new ProfileRegistry(store.db, target, () => false);
    registry.setDiscovered(["default"]);
    const cfg = { ...config, devNoAuth: true, dataDir: mkdtempSync(join(tmpdir(), "wardrobe-")) };
    const hub = new Hub(cfg, new FixtureSource(join(import.meta.dir, "../fixtures/board.json")), store, null, null);
    const app = createApp(cfg, hub, store, ".", { registry });
    type A = { id: string; avatar?: string; avatars?: string[] };
    const me = (b: { agents: A[] }) => b.agents.find((a) => a.id === "default")!;
    const upload = async () => {
      const fd = new FormData();
      fd.append("file", new File([PNG], "x.png", { type: "image/png" }));
      const r = await app.request("/api/agents-settings/default/avatar", { method: "POST", body: fd });
      expect(r.status).toBe(200);
      await Bun.sleep(2); // 名前に時刻（ms）を使うので、続けて上げても別の名前になるように
      return me((await r.json()) as { agents: A[] });
    };
    const patch = (body: unknown) => app.request("/api/agents-settings/default", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { target, upload, patch, me };
  };

  test("上げるたびに着せ替えに1枚ずつ増え、最新に着替える。持っている顔に切り替え・なし・外すができる", async () => {
    const { target, upload, patch, me } = setup();
    const first = await upload();
    const second = await upload();
    expect(second.avatars).toEqual([first.avatar!, second.avatar!]);
    expect(second.avatar).not.toBe(first.avatar);
    // 画面・通知に配る一覧（target）は、今の顔だけ。着せ替えの一覧は載せない
    expect(target[0].avatar).toBe(second.avatar);
    expect("avatars" in target[0]).toBe(false);

    // 前の顔に着替える
    let r = await patch({ avatar: first.avatar });
    expect(r.status).toBe(200);
    let a = me((await r.json()) as { agents: { id: string; avatar?: string; avatars?: string[] }[] });
    expect(a.avatar).toBe(first.avatar);
    expect(a.avatars?.length).toBe(2);
    expect(target[0].avatar).toBe(first.avatar);

    // 持っていない顔には着替えられない
    expect((await patch({ avatar: "/api/avatars/default-1.png" })).status).toBe(400);

    // なし（頭文字の丸）にしても、着せ替えには残る
    r = await patch({ avatar: null });
    a = me((await r.json()) as { agents: { id: string; avatar?: string; avatars?: string[] }[] });
    expect(a.avatar).toBeUndefined();
    expect(a.avatars?.length).toBe(2);

    // 外す
    await patch({ avatar: second.avatar });
    r = await patch({ removeAvatar: second.avatar });
    a = me((await r.json()) as { agents: { id: string; avatar?: string; avatars?: string[] }[] });
    expect(a.avatars).toEqual([first.avatar!]);
    expect(a.avatar).toBeUndefined();
    expect((await patch({ removeAvatar: second.avatar })).status).toBe(400);
  });
});
