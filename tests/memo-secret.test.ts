// 秘密のメモ（E2EE）段3: 鍵束・本文の暗号化（shared/memo-crypto）と、サーバー側の取り扱い（memos.ts）
import { describe, expect, test } from "bun:test";
import {
  addPrf,
  changePassword,
  createKeyring,
  CryptoError,
  decryptBody,
  encryptBody,
  ENVELOPE_PREFIX,
  isEnvelope,
  parseKeyring,
  recoveryCodeFrom,
  recoveryCodeParse,
  removePrf,
  renewRecovery,
  unlockKeyring,
} from "../src/shared/memo-crypto";
import { MemoStore } from "../src/server/memos";
import { MemoSpool } from "../src/server/memo-spool";
import { Store } from "../src/server/store";

const fresh = () => new MemoStore(new Store(":memory:").db);
const PW = "ひみつの合言葉 2026";

describe("鍵束と本文の暗号", () => {
  test("作る→パスワード・回復コードのどちらでも開き、本文を暗号化して戻せる", async () => {
    const made = await createKeyring(PW);
    expect(made.keyring.wraps.map((w) => w.kind)).toEqual(["password", "recovery"]);
    // 鍵束にも、回復コードにも、鍵の生の値は入らない（暗号文と塩だけ）
    expect(JSON.stringify(made.keyring)).not.toContain(made.recoveryCode);

    const enc = await encryptBody(made.master, 7, "パスワード: hunter2");
    expect(isEnvelope(enc)).toBe(true);
    expect(enc.startsWith(ENVELOPE_PREFIX)).toBe(true);
    expect(enc).not.toContain("hunter2");
    // 同じ本文でも暗号文は毎回違う（IV）
    expect(await encryptBody(made.master, 7, "パスワード: hunter2")).not.toBe(enc);

    const viaPw = await unlockKeyring(made.keyring, { kind: "password", password: PW });
    expect(await decryptBody(viaPw, 7, enc)).toBe("パスワード: hunter2");
    // 全角半角のゆれ（NFKC）で開けなくならない
    const viaWidth = await unlockKeyring(made.keyring, { kind: "password", password: "ひみつの合言葉　２０２６" });
    expect(await decryptBody(viaWidth, 7, enc)).toBe("パスワード: hunter2");
    // 回復コードは、小文字・空白・ハイフン抜けでも開く
    const viaCode = await unlockKeyring(made.keyring, { kind: "recovery", code: made.recoveryCode.toLowerCase().replace(/-/g, " ") });
    expect(await decryptBody(viaCode, 7, enc)).toBe("パスワード: hunter2");
  }, 20_000);

  test("違うパスワード・違う回復コード・別のメモの id・壊れた暗号文は開けない", async () => {
    const made = await createKeyring(PW);
    const enc = await encryptBody(made.master, 7, "秘密");
    await expect(unlockKeyring(made.keyring, { kind: "password", password: "ちがう合言葉です" })).rejects.toBeInstanceOf(CryptoError);
    await expect(unlockKeyring(made.keyring, { kind: "recovery", code: recoveryCodeFrom(new Uint8Array(20)) })).rejects.toBeInstanceOf(CryptoError);
    // 暗号文を別のメモに差し替えても開けない
    await expect(decryptBody(made.master, 8, enc)).rejects.toBeInstanceOf(CryptoError);
    // 別の鍵束の鍵でも開けない
    const other = await createKeyring("べつの合言葉です");
    await expect(decryptBody(other.master, 7, enc)).rejects.toBeInstanceOf(CryptoError);
    // 1 文字変えると開けない（改ざん検知）
    const i = ENVELOPE_PREFIX.length + 30;
    const tampered = enc.slice(0, i) + (enc[i] === "A" ? "B" : "A") + enc.slice(i + 1);
    await expect(decryptBody(made.master, 7, tampered)).rejects.toBeInstanceOf(CryptoError);
    await expect(decryptBody(made.master, 7, "平文です")).rejects.toBeInstanceOf(CryptoError);
  }, 20_000);

  test("短いメモパスワードは断る", async () => {
    await expect(createKeyring("1234567")).rejects.toThrow("8 文字以上");
  });

  test("パスワード変更・回復コードの作り直し・指紋（PRF）の追加と取り外し", async () => {
    const made = await createKeyring(PW);
    const enc = await encryptBody(made.master, 3, "本文");

    const ring2 = await changePassword(made.keyring, { kind: "password", password: PW }, "あたらしい合言葉です");
    await expect(unlockKeyring(ring2, { kind: "password", password: PW })).rejects.toBeInstanceOf(CryptoError);
    expect(await decryptBody(await unlockKeyring(ring2, { kind: "password", password: "あたらしい合言葉です" }), 3, enc)).toBe("本文");
    // 回復コードは変わらず使える（同じ MK なので、前に暗号化した本文も開く）
    expect(await decryptBody(await unlockKeyring(ring2, { kind: "recovery", code: made.recoveryCode }), 3, enc)).toBe("本文");

    const renewed = await renewRecovery(ring2, { kind: "password", password: "あたらしい合言葉です" });
    expect(renewed.recoveryCode).not.toBe(made.recoveryCode);
    await expect(unlockKeyring(renewed.keyring, { kind: "recovery", code: made.recoveryCode })).rejects.toBeInstanceOf(CryptoError);
    expect(await decryptBody(await unlockKeyring(renewed.keyring, { kind: "recovery", code: renewed.recoveryCode }), 3, enc)).toBe("本文");

    // 指紋: PRF の値（32 バイト）で開く。違う値では開けない
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const ring3 = await addPrf(renewed.keyring, { kind: "recovery", code: renewed.recoveryCode }, "cred-1", secret, salt, "Nothing Phone");
    expect(ring3.wraps.map((w) => w.kind)).toEqual(["password", "recovery", "prf"]);
    expect(await decryptBody(await unlockKeyring(ring3, { kind: "prf", credId: "cred-1", secret }), 3, enc)).toBe("本文");
    await expect(unlockKeyring(ring3, { kind: "prf", credId: "cred-1", secret: crypto.getRandomValues(new Uint8Array(32)) })).rejects.toBeInstanceOf(CryptoError);
    await expect(unlockKeyring(ring3, { kind: "prf", credId: "cred-2", secret })).rejects.toBeInstanceOf(CryptoError);
    // 取り外すとパスワードだけに戻る
    expect(removePrf(ring3, "cred-1").wraps.map((w) => w.kind)).toEqual(["password", "recovery"]);
    // 鍵束は JSON にして戻しても使える（サーバーを通る）
    expect(parseKeyring(JSON.parse(JSON.stringify(ring3))).wraps.length).toBe(3);
  }, 30_000);

  test("鍵束の形が壊れていたら使わない", async () => {
    const made = await createKeyring(PW);
    const bad = (f: (r: any) => void) => {
      const r = JSON.parse(JSON.stringify(made.keyring));
      f(r);
      return () => parseKeyring(r);
    };
    expect(bad((r) => (r.v = 2))).toThrow(CryptoError);
    expect(bad((r) => (r.wraps = []))).toThrow(CryptoError);
    expect(bad((r) => (r.wraps[0].iter = 10))).toThrow(CryptoError); // 回数を下げて弱くする改ざん
    expect(bad((r) => (r.wraps[1].kind = "password"))).toThrow(CryptoError); // パスワードの包みは 1 つだけ
    expect(bad((r) => (r.wraps.push({ kind: "x", iv: "a", ct: "a" })))).toThrow(CryptoError);
  });

  test("回復コードは 32 文字（160 ビット）で、往復できる", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const code = recoveryCodeFrom(bytes);
    expect(code.replace(/-/g, "").length).toBe(32);
    expect(Array.from(recoveryCodeParse(code))).toEqual(Array.from(bytes));
    expect(() => recoveryCodeParse("ABCD")).toThrow(CryptoError);
  });
});

describe("サーバーの秘密のメモ", () => {
  const env = async (id: number, text = "秘密の本文") => encryptBody((await createKeyring(PW)).master, id, text);

  test("秘密にすると、本文は暗号文だけ・一覧の抜粋と検索には出ない・履歴の平文は消える", async () => {
    const s = fresh();
    const m = s.create({ title: "銀行", body: "暗証番号 4321", tags: ["お金"] }, "app", 1000);
    s.update(m.id, { body: "暗証番号 4321 追記" }, "app", 2000);
    expect(s.list({ q: "4321" }).memos.map((x) => x.id)).toEqual([m.id]);

    const cipher = await env(m.id);
    // 平文のまま秘密にはできない・エージェントは秘密にできない
    expect(() => s.update(m.id, { secret: true, body: "平文のまま" }, "app", 3000)).toThrow("暗号文");
    expect(() => s.update(m.id, { secret: true }, "app", 3000)).toThrow("暗号化した本文");
    expect(() => s.update(m.id, { secret: true, body: cipher }, "hermes/default", 3000)).toThrow("画面からだけ");

    const sec = s.update(m.id, { secret: true, body: cipher }, "app", 3000);
    expect(sec.secret).toBe(true);
    expect(sec.body).toBe(cipher);
    expect(sec.title).toBe("銀行");
    expect(sec.tags).toEqual(["お金"]);
    // 題・タグ・日時・親子は平文のまま
    expect(s.list({ q: "銀行" }).memos[0]).toMatchObject({ id: m.id, secret: true, excerpt: "", tags: ["お金"] });
    // 本文では当たらない（暗号文にも、前の平文にも）
    expect(s.list({ q: "4321" }).memos).toEqual([]);
    expect(s.list({ q: ENVELOPE_PREFIX.slice(0, 8) }).memos).toEqual([]);
    // 履歴の平文は消えている（題は残る）
    const hist = s.history(m.id);
    expect(hist.length).toBe(3);
    expect(hist.some((e) => e.body.includes("4321"))).toBe(false);
    expect(hist.filter((e) => e.body !== "").map((e) => e.body)).toEqual([cipher]);
    // DB のどの表にも平文が残っていない
    const db = (s as unknown as { db: import("bun:sqlite").Database }).db;
    for (const t of ["memos", "memo_events", "search_fts"]) expect(JSON.stringify(db.query(`SELECT * FROM ${t}`).all())).not.toContain("4321");
  }, 20_000);

  test("秘密のメモの本文は、暗号文だけ受ける（切り詰めない・平文・追記は断る）", async () => {
    const s = fresh();
    const m = s.create({ title: "x", body: "a" }, "app", 1000);
    const cipher = await env(m.id);
    s.update(m.id, { secret: true, body: cipher }, "app", 2000);
    const cipher2 = await env(m.id, "書き直し");
    expect(s.update(m.id, { body: cipher2 }, "app", 3000).body).toBe(cipher2);
    expect(() => s.update(m.id, { body: "平文の上書き" }, "app", 4000)).toThrow("暗号文");
    expect(() => s.update(m.id, { body: cipher2 }, "hermes/default", 4000)).toThrow("画面からだけ");
    expect(() => s.append(m.id, "追記", "hermes/default", 4000)).toThrow("秘密のメモには足せない");
    // 題・タグは平文でエージェントも直せる。本文（暗号文）は変わらない
    const t = s.update(m.id, { title: "新しい題", tags: ["a"] }, "hermes/default", 5000);
    expect(t).toMatchObject({ title: "新しい題", tags: ["a"], body: cipher2, secret: true });
    // 新しく作るときに秘密にはできない
    expect(() => s.create({ title: "y", body: cipher, secret: true }, "app")).toThrow("作ったあとで");
    // 大きすぎる暗号文は断る（切り詰めると壊れるので）
    expect(() => s.update(m.id, { body: ENVELOPE_PREFIX + "A".repeat(500_000) }, "app", 6000)).toThrow("大きすぎる");
  }, 20_000);

  test("秘密をやめる: 開いた本文を一緒に渡す", async () => {
    const s = fresh();
    const m = s.create({ title: "x", body: "a" }, "app", 1000);
    s.update(m.id, { secret: true, body: await env(m.id) }, "app", 2000);
    expect(() => s.update(m.id, { secret: false }, "app", 3000)).toThrow("開いた本文");
    const back = s.update(m.id, { secret: false, body: "もどした本文" }, "app", 3000);
    expect(back.secret).toBeUndefined();
    expect(s.list({ q: "もどした" }).memos.map((x) => x.id)).toEqual([m.id]);
  }, 20_000);

  test("エージェント窓口（plasmod-memo）には、秘密のメモの本文を見せない", async () => {
    const s = fresh();
    const m = s.create({ title: "銀行", body: "a" }, "app", 1000);
    s.update(m.id, { secret: true, body: await env(m.id) }, "app", 2000);
    const spool = new MemoSpool(s, "/nonexistent", new Map());
    expect(spool.run("get", { id: m.id }, "hermes")).toMatchObject({ title: "銀行", body: "", secret: true });
    expect((spool.run("history", { id: m.id }, "hermes") as { body: string }[]).every((e) => e.body === "")).toBe(true);
    expect(() => spool.run("append", { id: m.id, text: "x" }, "hermes")).toThrow("足せない");
    expect(() => spool.run("update", { id: m.id, body: "x" }, "hermes")).toThrow("画面からだけ");
  }, 20_000);

  test("鍵束: 最初は無い・置ける・替えるには今の更新時刻が要る・形が違えば断る", async () => {
    const s = fresh();
    expect(s.keyring()).toBeNull();
    const a = (await createKeyring(PW)).keyring;
    const { updatedAt } = s.putKeyring(a, undefined, 1000);
    expect(s.keyring()).toEqual({ keyring: a, updatedAt });
    // すでにあるのに、基準なし・古い基準では上書きできない
    expect(() => s.putKeyring(a, undefined)).toThrow("ほかで変えられています");
    expect(() => s.putKeyring(a, updatedAt - 1)).toThrow("ほかで変えられています");
    const b = await changePassword(a, { kind: "password", password: PW }, "べつの合言葉です");
    expect(s.putKeyring(b, updatedAt, 2000).updatedAt).toBeGreaterThan(updatedAt);
    expect(() => s.putKeyring({ v: 1, wraps: [] }, 2000)).toThrow();
    // 鍵束は同期（changedSince）には載らない
    expect(JSON.stringify(s.changedSince(0))).not.toContain("wraps");
  }, 30_000);

  test("APK の指紋開錠: iv + 暗号文（60 バイト）の塩を持つ prf の包みでも、鍵束の検証を通り、開ける", async () => {
    const made = await createKeyring(PW);
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const blob = crypto.getRandomValues(new Uint8Array(60));
    const ring = await addPrf(made.keyring, { kind: "password", password: PW }, "plasmod-memo-test", secret, blob, "この端末（APK）");
    const back = parseKeyring(JSON.parse(JSON.stringify(ring)));
    const mk = await unlockKeyring(back, { kind: "prf", credId: "plasmod-memo-test", secret });
    expect(mk).toBeTruthy();
    // 長すぎる塩は断る
    const bad = JSON.parse(JSON.stringify(ring));
    bad.wraps.find((w: { kind: string }) => w.kind === "prf").salt = "A".repeat(200);
    expect(() => parseKeyring(bad)).toThrow();
  }, 30_000);
});
