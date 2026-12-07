import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppSettings } from "../src/server/profiles";
import { Store } from "../src/server/store";

describe("取り除いた音声認識 API の後片付け", () => {
  test("起動時に、画面から保存された API キー（speech_key_*）だけを消す", () => {
    const dir = mkdtempSync(join(tmpdir(), "speech-cleanup-"));
    try {
      const path = join(dir, "app.db");
      const first = new Store(path);
      const s = new AppSettings(first.db);
      s.set("speech_key_aqua", "AQUAKEY-111111");
      s.set("speech_key_typeless", "tls_sk_222222");
      s.set("speechXkeyXother", "残す");
      s.set("owner", "とうま");
      first.db.close();

      const again = new Store(path);
      const keys = (again.db.query("SELECT key FROM app_settings ORDER BY key").all() as { key: string }[]).map((r) => r.key);
      expect(keys).toEqual(["owner", "speechXkeyXother"]);
      again.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("app_settings がまだ無い DB でも起動できる", () => {
    expect(() => new Store(":memory:")).not.toThrow();
  });
});
