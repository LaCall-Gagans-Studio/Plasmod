import { describe, expect, test } from "bun:test";
import { biometricName, effectiveMethod } from "../src/web/owner-auth";

const key = { id: "k1", kind: "android" as const, name: "電話", created_at: 0, last_used_at: null };

describe("本人確認の方式（端末ごと）", () => {
  test("読めないうち・鍵が無いうちはパスワード", () => {
    expect(effectiveMethod(null, "passkey", true)).toBe("password");
    expect(effectiveMethod({ method: "password", passkeys: [] }, "passkey", true)).toBe("password");
  });
  test("端末で選んだものを使う。選んでいなければパスワード", () => {
    const info = { method: "password" as const, passkeys: [key] };
    expect(effectiveMethod(info, "passkey", true)).toBe("passkey");
    expect(effectiveMethod(info, "password", true)).toBe("password");
    expect(effectiveMethod(info, null, true)).toBe("password");
  });
  test("生体認証が使えない端末は、選んでいてもパスワード（ほかの端末の設定に引きずられない）", () => {
    expect(effectiveMethod({ method: "password", passkeys: [key] }, "passkey", false)).toBe("password");
  });
  test("「生体認証だけ」のときは、どの端末も生体認証", () => {
    expect(effectiveMethod({ method: "passkey", passkeys: [key] }, "password", true)).toBe("passkey");
    expect(effectiveMethod({ method: "passkey", passkeys: [key] }, null, false)).toBe("passkey");
  });
});

describe("生体認証の名前", () => {
  test("端末の名前があればそれ、無ければ種類から", () => {
    expect(biometricName({ setting: "顔認証と指紋認証", fingerprint: true, face: true })).toBe("顔認証と指紋認証");
    expect(biometricName({ fingerprint: true, face: true })).toBe("指紋・顔");
    expect(biometricName({ face: true })).toBe("顔");
    expect(biometricName({ fingerprint: true })).toBe("指紋");
    expect(biometricName(null)).toBe("生体認証（指紋・顔）");
  });
});
