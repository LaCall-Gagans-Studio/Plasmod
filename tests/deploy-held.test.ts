import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { tailscaleEnv } from "../src/server/auth";
import { BridgeClient } from "../src/server/bridge";
import { config } from "../src/server/config";
import { applyHeldCommand, findHeldDeploy, type Git, type HeldDeploy } from "../src/server/deploy-held";
import { Hub } from "../src/server/hub";
import { FixtureSource } from "../src/server/kanban";
import { RootClient } from "../src/server/root";
import { Store } from "../src/server/store";

const LAST = "a".repeat(40);
const HEAD = "b".repeat(40);
const dirs: string[] = [];
let srv: Server | null = null;
afterEach(() => {
  srv?.close();
  srv = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "held-test-"));
  dirs.push(d);
  return d;
};

/** 偽の git。rev-parse・diff・log・rev-list に決まった答えを返す */
const fakeGit =
  (head: string, files: string[]): Git =>
  async (args) =>
    args[0] === "rev-parse" ? `${head}\n` : args[0] === "diff" ? `${files.join("\n")}\n` : args[0] === "log" ? "Merge pull request #105\n" : "3\n";

const stateWith = (deployed: string) => {
  const d = tmp();
  writeFileSync(join(d, "deployed"), `${deployed}\n`);
  return d;
};

describe("自動デプロイの保留を見つける", () => {
  test("root の部品が差に入っていれば、保留として返す", async () => {
    const h = await findHeldDeploy(stateWith(LAST), fakeGit(HEAD, ["src/web/App.tsx", "broker/plasmod-broker", "deploy/systemd/plasmod.service", "deploy/memo-spool/x.sh"]));
    expect(h).toEqual({ last: LAST, commit: HEAD, subject: "Merge pull request #105", files: ["broker/plasmod-broker", "deploy/systemd/plasmod.service"], count: 3 });
  });

  test("アプリだけの変更・反映済み・自動デプロイが無いときは null", async () => {
    expect(await findHeldDeploy(stateWith(LAST), fakeGit(HEAD, ["src/web/App.tsx"]))).toBeNull();
    expect(await findHeldDeploy(stateWith(LAST), fakeGit(LAST, ["broker/x"]))).toBeNull();
    expect(await findHeldDeploy(join(tmp(), "none"), fakeGit(HEAD, ["broker/x"]))).toBeNull();
    expect(await findHeldDeploy(stateWith("not-a-sha"), fakeGit(HEAD, ["broker/x"]))).toBeNull();
  });

  test("root に渡す 1 行は request-held.sh と同じ形。commit が16進40桁でなければ作らない", () => {
    expect(applyHeldCommand({ last: LAST, commit: HEAD }, "/usr/local/sbin/plasmod-apply-held")).toBe(`COMMIT=${HEAD} LAST=${LAST} /usr/local/sbin/plasmod-apply-held`);
    expect(() => applyHeldCommand({ last: LAST, commit: "x; rm -rf /" })).toThrow();
  });
});

const EMAIL = "owner@example.com";
const cfg = { ...config, allowedLogins: [EMAIL], devNoAuth: false, tailscaleSelfIps: ["100.64.0.1"] };
const ME = { "Tailscale-User-Login": EMAIL, "X-Forwarded-For": "100.64.0.9" };
const PW = "hunter2-very-secret";
const HELD: HeldDeploy = { last: LAST, commit: HEAD, subject: "s", files: ["broker/plasmod-broker"], count: 1 };

function setup(held: HeldDeploy | null, reply: Record<string, unknown> = { ok: true, id: "20261205010203-abcdef", status: "approved" }) {
  const sock = join(tmp(), "app.sock");
  const seen: Record<string, unknown>[] = [];
  srv = createServer((c) => {
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString();
      if (!buf.includes("\n")) return;
      seen.push(JSON.parse(buf.split("\n")[0]));
      c.end(JSON.stringify(reply) + "\n");
    });
  }).listen(sock);
  const store = new Store(":memory:");
  const hub = new Hub(cfg, new FixtureSource(join(import.meta.dir, "../fixtures/board.json")), store, new BridgeClient("/nonexistent"), null);
  const raw = createApp(cfg, hub, store, ".", { rootd: new RootClient(sock, 2000), deployHeld: async () => held });
  const req = (path: string, init?: RequestInit) => raw.request(path, init, tailscaleEnv());
  const post = (headers: Record<string, string>, body: unknown) =>
    req("/api/root/deploy-held", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { req, post, seen };
}

describe("保留の帯（アプリの API）", () => {
  test("本人なら保留を見られる。本人でなければ見られない", async () => {
    const { req } = setup(HELD);
    const r = await req("/api/root/deploy-held", { headers: ME });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { held: HeldDeploy }).held).toEqual(HELD);
    expect((await req("/api/root/deploy-held")).status).toBe(403);
  });

  test("パスワードで反映を頼むと、決まった 1 行を plasmod-rootd の run に渡す", async () => {
    const { post, seen } = setup(HELD);
    const r = await post(ME, { commit: HEAD, password: PW });
    expect(r.status).toBe(200);
    expect(seen).toEqual([{ op: "run", command: applyHeldCommand(HELD), password: PW, by: `${EMAIL}（Tailscale）` }]);
    expect(JSON.stringify(await r.json())).not.toContain(PW);
  });

  test("本人でない・パスワード無し・保留が無い・見た内容と main が違うときは root に届かない", async () => {
    const { post, seen } = setup(HELD);
    expect((await post({}, { commit: HEAD, password: PW })).status).toBe(403);
    expect((await post(ME, { commit: HEAD })).status).toBe(400);
    const changed = await post(ME, { commit: LAST, password: PW });
    expect(changed.status).toBe(409);
    expect(((await changed.json()) as { code: string }).code).toBe("changed");
    expect(seen).toEqual([]);
    srv?.close();
    const none = setup(null);
    expect((await none.post(ME, { commit: HEAD, password: PW })).status).toBe(409);
    expect(none.seen).toEqual([]);
  });

  test("パスワード誤りは 403", async () => {
    const { post } = setup(HELD, { ok: false, code: "bad_password", error: "パスワードが違う" });
    expect((await post(ME, { commit: HEAD, password: "x" })).status).toBe(403);
  });
});
