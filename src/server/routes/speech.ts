// 音声入力: 使える音声認識の一覧と、録った音声を文字にする口
import type { RouteContext } from "./context";
import { recognizeSpeech, SpeechError, speechEngines } from "../speech";

export function speechRoutes({ app, cfg }: RouteContext) {
  app.get("/api/speech/engines", (c) => c.json(speechEngines(cfg)));
  app.post("/api/speech/recognize", async (c) => {
    try {
      const text = await recognizeSpeech(c.req.query("engine") ?? "", new Uint8Array(await c.req.arrayBuffer()), cfg);
      return c.json({ ok: true, text });
    } catch (e) {
      if (e instanceof SpeechError) return c.json({ ok: false, error: e.message }, e.status as 400);
      return c.json({ ok: false, error: "音声認識に失敗した" }, 500);
    }
  });
}
