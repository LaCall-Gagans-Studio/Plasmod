// セッションの本文（会話・ターミナルの表示）
import { IconButton, useConfirm } from "./sheet";
import { Dots, MiniAmoeba } from "./dots";
import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentProfile, ApprovalPrompt, ChatMessage, ClaudeLimits, HermesMessage, NousCredits, SessionView } from "../shared/types";
import { accountMeterView } from "../shared/accounts";
import { resetIn } from "./usage-chart";
import { act } from "./api";
import { Avatar } from "./ui";
import { awaitingReply, discard, imageUrl, isDelivered, type Outgoing, retry } from "./outbox";
import { MediaList } from "./Media";
import { ChoiceContext, Linkify, RichText } from "./markdown";
import { parseTerminal, type TermBlock } from "./terminal";
import { UploadBar } from "./upload";
import { glideEase, glideMs, usd, creditsUsed, claudeLimitItems, hiddenSteps, liveStepsIndex, outgoingIsTalk, type OlderState } from "./session-data";
import { Skeleton } from "./loading";

/** 自分の発言の吹き出し（右寄せ）。広い画面では横に伸びすぎないよう幅を絞る */
const BUBBLE = "max-w-[88%] self-end whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-chip px-3 py-2 font-sans text-[13px] leading-relaxed text-ink md:max-w-[70%]";

/** 話している相手（返事の左にプロフィール画像と名前を出す）。渡さなければ従来の「⏺」 */
const WhoContext = createContext<AgentProfile | undefined>(undefined);

/** AI の返事（左に相手の画像（無ければ「⏺」）、右に本文。本文に見出し・箇条書きなどの塊があっても揃う）。first なら名前も出す */
function Reply({ children, first = true }: { children: ReactNode; first?: boolean }) {
  const who = useContext(WhoContext);
  return (
    <div className="flex gap-1.5 break-words text-ink">
      {who ? (
        <span className="mt-0.5 flex-none"><Avatar p={who} size={22} /></span>
      ) : (
        <span className="flex-none text-[#D97757]">⏺</span>
      )}
      <div className="min-w-0 flex-1">
        {who && first && <div className="mb-0.5 font-sans text-[11px] font-semibold text-mute">{who.name}</div>}
        {children}
      </div>
    </div>
  );
}

/**
 * 返事の中の選択肢（```choices）を押せるのは、いちばん新しい発言のときだけ（送信中も押せない）。
 * それより前の返事には、次に送った発言を chosen として渡す（押した選択肢に印が付く）
 */
function choiceState<T>(msgs: T[], i: number, isUser: (m: T) => boolean, text: (m: T) => string, choose?: (t: string) => void) {
  const later = msgs.slice(i + 1);
  const next = later.find(isUser);
  return { onChoose: choose, active: !!choose && later.length === 0, chosen: next ? text(next).trim() : undefined };
}

function ChoiceScope({ children, ...v }: { children: ReactNode; onChoose?: (t: string) => void; active: boolean; chosen?: string }) {
  return <ChoiceContext.Provider value={v}>{children}</ChoiceContext.Provider>;
}

function ChatMessageView({ m, first }: { m: ChatMessage; first: boolean }) {
  // 取り出せるファイルがあれば画像・ファイルとして出す。無ければ（古い記録）名前だけ
  const files = m.media?.length ? <MediaList items={m.media} /> : m.attachments.length > 0 && <div className="mt-1 text-[11px] text-mute">📎 {m.attachments.join(", ")}</div>;
  // 見た目は Hermes の会話と同じ（自分の発言は右の吹き出し、返事は「⏺ 」）
  if (m.author === "owner")
    return (
      <div className={BUBBLE}>
        <Linkify text={m.content} />
        {files}
      </div>
    );
  if (m.author === "system" || m.author === "other")
    return <div className="whitespace-pre-wrap break-words text-[11px] leading-snug text-mute">{m.content}</div>;
  return (
    <Reply first={first}>
      <RichText text={m.content} />
      {files}
    </Reply>
  );
}

function TermBlockView({ b, compact }: { b: TermBlock; compact: boolean }) {
  const [open, setOpen] = useState(false);
  switch (b.kind) {
    case "user":
      return <div className={BUBBLE}><Linkify text={b.text} /></div>;
    case "assistant":
      return (
        <div className="flex gap-2 text-[13.5px] leading-relaxed text-ink">
          <span className="mt-[0.55em] size-1.5 flex-none rounded-full bg-[#D97757]" aria-hidden="true" />
          <div className="min-w-0 whitespace-pre-wrap break-words"><Linkify text={b.text} /></div>
        </div>
      );
    case "tool": {
      const shown = open ? b.lines : b.lines.slice(0, compact ? 0 : 2);
      const rest = b.lines.length - shown.length;
      return (
        <div className="ml-3.5 border-l border-line pl-2.5 font-mono text-[10.5px] leading-snug text-mute">
          <div className="truncate">{b.title}</div>
          {shown.map((l, i) => <div key={i} className="truncate pl-2 text-mute">{l}</div>)}
          {rest > 0 && !compact && (
            <button onClick={() => setOpen(true)} className="pl-2 text-[10.5px] text-mute underline-offset-2 hover:underline">…あと {rest} 行</button>
          )}
        </div>
      );
    }
    case "status":
      return (
        <div className="flex items-center gap-2 text-[11px] text-mute">
          <span className="size-1.5 animate-pulse rounded-full bg-lime" aria-hidden="true" />
          {b.text}
        </div>
      );
  }
}

/** 添付の小さなプレビュー（画像はサムネイル、それ以外はファイル名） */
export function Thumb({ f, onRemove }: { f: File; onRemove?: () => void }) {
  const url = useMemo(() => imageUrl(f), [f]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return (
    <span className="relative flex h-14 max-w-[150px] flex-none items-center gap-1.5 overflow-hidden rounded-lg border border-line bg-panel pr-2 text-[11px] text-ink-2">
      {url ? <img src={url} alt={f.name} className="h-full w-14 flex-none object-cover" /> : <span className="flex h-full w-10 flex-none items-center justify-center bg-chip text-mute" aria-hidden="true">📄</span>}
      <span className="truncate">{f.name}</span>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`${f.name} を外す`} className="absolute right-0 top-0 flex size-5 items-center justify-center rounded-bl-md bg-ink/70 text-[11px] text-paper">×</button>
      )}
    </span>
  );
}

/** 送信中・送れなかった自分の発言。サーバーの返事を待たずに先に出す */
function OutgoingBubble({ o, talk = false, compact = false }: { o: Outgoing; talk?: boolean; compact?: boolean }) {
  const { ask, node } = useConfirm();
  return (
    // 相談の最初の発言（talk）は、履歴に載ってからの見た目（中央の札）で最初から出す。載った瞬間に吹き出しから札へ変わらないように
    <div className={talk ? "flex w-full flex-col items-center gap-1" : "flex max-w-[88%] flex-col items-end gap-1 self-end md:max-w-[70%]"}>
      {talk ? (
        <div className="w-full">
          <CenterCard kind="talk" text={o.text} compact={compact} failed={o.status === "failed"} />
          {o.files.length > 0 && <div className="mt-1.5 flex flex-wrap justify-center gap-1.5">{o.files.map((f, i) => <Thumb key={i} f={f} />)}</div>}
        </div>
      ) : (
      <div className={`whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-chip px-3 py-2 text-[13px] leading-relaxed text-ink ${o.status === "sending" ? "opacity-70" : ""} ${o.status === "failed" ? "ring-1 ring-orange" : ""}`}>
        <Linkify text={o.text} />
        {o.files.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1.5">{o.files.map((f, i) => <Thumb key={i} f={f} />)}</div>}
      </div>
      )}
      {o.status === "sending" &&
        (o.files.length > 0 ? (
          <div className="w-56 max-w-full"><UploadBar ratio={o.progress ?? 0} files={o.files} /></div>
        ) : (
          <span className="text-[10.5px] text-mute">送っています<Dots /></span>
        ))}
      {o.status === "failed" && (
        <span className="flex items-center gap-2 text-[11px] text-orange-ink" role="alert">
          送れなかった{o.error ? `（${o.error}）` : ""}
          <IconButton name="retry" label="再送" onClick={() => void retry(o.key)} size={15} className="!size-7 text-orange-ink" />
          <IconButton name="trash" label="消す" onClick={() => ask("送れなかった発言を消します。書いた内容は戻せません。", () => discard(o.key))} tone="danger" size={15} className="!size-7" />
        </span>
      )}
      {node}
    </div>
  );
}

/** スクロールする箱。一番下にいるときだけ新しい中身に追従し、遡っているときは「↓」で一番下へ戻れる */
function Scroller({ content, resetKey, className, children, onTop, prepended = 0 }: { content: string; resetKey: string; className: string; children: ReactNode; onTop?: () => void; prepended?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // 上に前の会話を足したら、その分だけ下げて、読んでいた位置を保つ
  const lastHeight = useRef(0);
  const lastPrepended = useRef(prepended);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prepended !== lastPrepended.current) {
      if (prepended > lastPrepended.current) el.scrollTop += el.scrollHeight - lastHeight.current;
      lastPrepended.current = prepended;
    }
    lastHeight.current = el.scrollHeight;
  });
  const [away, setAway] = useState(false);
  // 「↓」で一番下へ流れている間の rAF。0 なら流れていない
  const glide = useRef(0);
  const stopGlide = () => {
    if (glide.current) cancelAnimationFrame(glide.current);
    glide.current = 0;
  };
  /** 流れている途中で触れたとき。その場で止めて、「↓」を出し直す */
  const interrupt = () => {
    if (!glide.current) return;
    stopGlide();
    const el = ref.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setAway(!stick.current);
  };
  const toBottom = () => {
    stopGlide();
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
    stick.current = true;
    setAway(false);
  };
  /** 一番下へふわっと流れる。終点は毎フレーム取り直す（流れている間に増えた分も含める）。触れたらその場で止める */
  const glideToBottom = () => {
    const el = ref.current;
    if (!el) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return toBottom();
    stopGlide();
    const from = el.scrollTop;
    const dist = el.scrollHeight - el.clientHeight - from;
    if (dist < 2) return toBottom();
    const ms = glideMs(dist);
    const t0 = performance.now();
    setAway(false);
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      const to = el.scrollHeight - el.clientHeight;
      el.scrollTop = from + (to - from) * glideEase(p);
      if (p < 1) glide.current = requestAnimationFrame(step);
      else toBottom();
    };
    glide.current = requestAnimationFrame(step);
  };
  useEffect(() => stopGlide, []);
  // セッションを切り替えた・自分が送ったときは一番下から
  useEffect(toBottom, [resetKey]);
  useEffect(() => {
    if (stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [content]);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={ref}
        onWheel={interrupt}
        onTouchStart={interrupt}
        onPointerDown={interrupt}
        onScroll={(e) => {
          const el = e.currentTarget;
          // 流れている間は「離れた」とは見なさない（ボタンを出し直さない・追従も切らない）
          if (glide.current) return;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          setAway(!stick.current);
          if (onTop && el.scrollTop < 160) onTop();
        }}
        className={`${className} overscroll-y-contain`}
      >
        {children}
      </div>
      {away && (
        // 下中央（幅いっぱいの枠は押せないようにして、ボタンだけ押せる）
        <div className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center">
          <button onClick={glideToBottom} aria-label="一番下へ" className="pl-jump pointer-events-auto flex size-9 items-center justify-center rounded-full border border-line-2 bg-panel text-ink shadow-md">
            <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Hermes の途中経過（「ウェブを検索中: …」）。長いときは最後の3行だけ出して、残りは押すと開く。
 * 会話の最後の塊（live）は動いているのが分かるように畳まず積み重ねる（上限あり）。AI の返事かユーザーの発言が来たら畳む
 */
function StepsView({ steps, compact, live = false }: { steps: string[]; compact: boolean; live?: boolean }) {
  const [all, setAll] = useState(false);
  const hidden = hiddenSteps(steps.length, live && !compact, all);
  return (
    <div className="flex flex-col gap-0.5 border-l-2 border-line-2 pl-2.5 text-[11.5px] leading-snug text-mute">
      {hidden > 0 && !compact && (
        <button onClick={() => setAll(true)} className="self-start text-left underline-offset-2 hover:underline">…ほか {hidden} 件</button>
      )}
      {steps.slice(hidden).map((x, i) => <div key={i} className="truncate">{x}</div>)}
    </div>
  );
}

/** Hermes の内部通知（担当の処理結果など）。本人の発言ではないので、吹き出しにせず薄い通知として出す。長いときは押すと開く */
function NoticeView({ text, compact, from }: { text: string; compact: boolean; from?: "kanban" | "cron" | "talk" }) {
  if (from === "kanban") return <KanbanNotice text={text} compact={compact} />;
  if (from === "cron") return <CenterCard kind="cron" text={text} compact={compact} />;
  if (from === "talk") return <CenterCard kind="talk" text={text} compact={compact} />;
  const [open, setOpen] = useState(false);
  const long = text.length > 140 || text.includes("\n");
  const shown = open || compact ? text : text.split("\n")[0].slice(0, 140);
  return (
    <div role="note" className="flex flex-col gap-0.5 border-l-2 border-line-2 pl-2.5 font-sans text-[11.5px] leading-snug text-mute">
      <span className="text-[10.5px] font-bold tracking-wide">システム通知（あなたの発言ではない）</span>
      <span className="whitespace-pre-wrap break-words">{shown}{long && !open && !compact ? "…" : ""}</span>
      {long && !compact && <button onClick={() => setOpen(!open)} className="self-start underline-offset-2 hover:underline">{open ? "閉じる" : "全文を開く"}</button>}
    </div>
  );
}

/**
 * 定期実行（cron）の指示と、カードから「〇〇と話す」で送った相談の最初の発言。
 * どちらも長い指示文なので、右寄せの吹き出しにせず、画面の中央に「何が始めたか」が分かる札として出す。通常は要点だけ、押すと全文
 * アイコンは Lucide（ISC License, https://lucide.dev）の clock / message-circle
 */
function CenterCard({ kind, text, compact, failed = false }: { kind: "cron" | "talk"; text: string; compact: boolean; failed?: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const cron = kind === "cron";
  // 相談: 1行目は「カードの題名（相談）」。末尾の「〇〇から: …」（無ければ既定の依頼文）が、本人のひとこと
  const title = cron ? undefined : lines[0]?.replace(/（相談）$/, "");
  const note = cron ? undefined : [...lines].reverse().find((l) => /^[^:：\s]{1,20}から[:：]/.test(l))?.replace(/^[^:：]*[:：]\s*/, "") ?? lines.at(-1);
  const summary = cron ? lines[0]?.slice(0, 120) : note?.slice(0, 120);
  const icon = cron ? (
    <>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </>
  ) : (
    <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
  );
  return (
    <div role="note" aria-label={cron ? "定期実行の指示" : "カードから始めた相談"} className="flex w-full justify-center">
      <div className={`flex w-full max-w-[92%] flex-col items-center gap-1.5 rounded-2xl border border-line-2 bg-chip/50 px-4 py-3 text-center font-sans text-[12px] leading-snug text-mute md:max-w-[78%] ${failed ? "ring-1 ring-orange" : ""}`}>
        <span className="flex items-center justify-center gap-1.5 text-[10.5px] font-bold tracking-wide">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{icon}</svg>
          {cron ? "定期実行で始まりました" : "カードから相談を始めました"}
        </span>
        {title && <span className="break-words text-[13px] font-semibold text-ink">{title}</span>}
        {!open && summary && <span className="break-words">{summary}{!compact && (cron ? lines.length > 1 || (lines[0]?.length ?? 0) > 120 : (note?.length ?? 0) > 120) ? "…" : ""}</span>}
        {open && !compact && <span className="whitespace-pre-wrap break-words text-left text-[11.5px] opacity-80">{text}</span>}
        {!compact && <button onClick={() => setOpen(!open)} className="underline-offset-2 hover:underline">{open ? "閉じる" : cron ? "指示の全文を開く" : "送った内容を開く"}</button>}
      </div>
    </div>
  );
}

/**
 * カンバンからの通知（担当カードの状態）。画面の中央に、カンバンからだと分かる札として出す
 * （本人の発言の右寄せの吹き出しと取り違えない）。通常は1〜2行、押すと全文
 */
function KanbanNotice({ text, compact }: { text: string; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const lines = text.split("\n").filter((l) => l.trim());
  const head = lines.find((l) => /^Task /.test(l)) ?? lines[0] ?? "";
  const title = lines.find((l) => l.startsWith("Title:"))?.slice(6).trim();
  const result = lines.find((l) => l.startsWith("Result:"))?.slice(7).trim();
  const done = /completed/.test(head);
  const blocked = /blocked/.test(head);
  return (
    <div role="note" aria-label="カンバンからの通知" className="flex w-full justify-center">
      <div className="flex w-full max-w-[92%] flex-col gap-1 rounded-xl border border-line-2 bg-chip/50 px-3 py-2 text-center font-sans text-[11.5px] leading-snug text-mute md:max-w-[78%]">
        <span className="flex items-center justify-center gap-1.5 text-[10.5px] font-bold tracking-wide">
          <span className="rounded-full border border-line-2 px-1.5 py-px">カンバン</span>
          {done ? "完了" : blocked ? "止まっています" : "通知"}
        </span>
        {title && <span className="break-words text-[12px] font-semibold text-ink">{title}</span>}
        {!open && compact && result ? <span className="whitespace-pre-wrap break-words">{result}</span> : !title && <span className="break-words">{head}</span>}
        {open && !compact && <span className="whitespace-pre-wrap break-words text-left opacity-80">{text}</span>}
        {!compact && <button onClick={() => setOpen(!open)} className="self-center underline-offset-2 hover:underline">{open ? "閉じる" : "全文を開く"}</button>}
      </div>
    </div>
  );
}

/** 承認待ち。上のカードと同じ判断（許可・拒否）をチャットの中でも押せる */
function ApprovalBar({ a }: { a: ApprovalPrompt }) {
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    setBusy(null);
    setSent(null);
    setError("");
  }, [a.key]);
  const answer = async (option: "allow" | "deny") => {
    setBusy(option);
    setError("");
    try {
      await act(a.key, option, "");
      setSent(option === "allow" ? "許可した" : "拒否した");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div role="group" aria-label="承認待ち" className="flex flex-col gap-2 rounded-xl border border-orange-ink/40 bg-orange/10 p-3 font-sans text-[13px]">
      <div className="font-semibold text-orange-ink">⏸ 承認待ち: {a.title.replace(/^承認が必要: /, "")}</div>
      {a.body && <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[12px] leading-snug text-ink-2">{a.body}</pre>}
      {sent ? (
        <div className="text-mute" role="status">{sent}。続きを待っています<Dots /></div>
      ) : (
        <div className="flex gap-2">
          <button disabled={!!busy} onClick={() => void answer("allow")} className="min-h-11 flex-[2] rounded-pill bg-approve text-sm font-bold text-on-approve disabled:opacity-40">{busy === "allow" ? "送っています…" : "許可"}</button>
          <button disabled={!!busy} onClick={() => void answer("deny")} className="min-h-11 flex-1 rounded-pill border border-line-2 text-sm font-semibold text-ink disabled:opacity-40">{busy === "deny" ? "送っています…" : "拒否"}</button>
        </div>
      )}
      {error && <div className="text-orange-ink" role="alert">⚠ {error}</div>}
    </div>
  );
}

export function CreditsLine({ c }: { c: NousCredits }) {
  const u = creditsUsed(c);
  if (c.paidAccess === false)
    return (
      <div role="status" className="border-b border-line bg-orange/10 px-4 py-2 font-sans text-[12px] text-orange-ink">
        ⚠ Nous の有料モデルが使えない状態と報告されています{c.reason ? `（${c.reason}）` : ""}{u ? `［${usd(u.used)} / ${usd(u.cap)}］` : ""}。ChatGPT のプラン共有など Nous の残高を使わないモデルは、この表示と関係なく使える場合があります。使えるなら、そのまま送れます（表示は1分ごとに確認し直します）
        {c.error && <span className="block text-mute">※ {c.error}。この表示は古い可能性があります</span>}
        <span className="block text-mute">失敗した直後に同じ依頼を送り直すと、実行済みの操作が二重になることがあります。先に会話の記録を確かめてください</span>
      </div>
    );
  // 中身は使用量の画面のメーターと同じ（接続先の名前では分けない。トップアップ・月の枠・サブスクの枠を返ってきた形で出し分ける）
  const v = accountMeterView({ ...c, label: c.label ?? "Nous" });
  if (v.muted) return null; // 残高も枠も返さない接続先は、セッションの上には何も出さない
  // サブスクは、いちばん使っている枠を1本の棒にする
  const top = v.rows.reduce<(typeof v.rows)[number] | null>((a, r) => (r.ratio !== null && (!a || a.ratio === null || r.ratio > a.ratio) ? r : a), null);
  const ratio = v.ratio ?? top?.ratio ?? null;
  return (
    <div className="flex items-center gap-2.5 border-b border-line px-4 py-1.5 text-[11px] text-mute">
      <span className="flex-none">{v.title}</span>
      {ratio !== null ? (
        <div className="h-1.5 min-w-0 flex-1 rounded bg-line" title={top ? `${top.label} ${top.note ?? ""}` : v.note}>
          <div className="h-1.5 rounded" style={{ width: `${Math.min(100, Math.max(2, ratio * 100))}%`, background: v.warn ? "#FF8A3D" : "#8FB8FF" }} />
        </div>
      ) : (
        <span className="min-w-0 flex-1 truncate">{v.failed ? v.note : top ? `${top.label} ${top.note ?? ""}` : v.kind === "topup" ? "残高" : v.note}</span>
      )}
      {!v.failed && <span className={`flex-none font-mono ${v.warn ? "text-orange-ink" : ""}`}>{v.value}</span>}
    </div>
  );
}

/** Claude のサブスクの枠（5時間・週・月の追加利用）。Nous の行と同じ高さの1行に並べる */
export function ClaudeLimitsLine({ l }: { l: ClaudeLimits | { error: string } }) {
  if ("error" in l)
    return (
      <div className="flex items-center gap-2.5 border-b border-line px-4 py-1.5 text-[11px] text-mute">
        <span className="flex-none">Claude</span>
        <span className="min-w-0 flex-1 truncate">{l.error}</span>
      </div>
    );
  const items = claudeLimitItems(l);
  if (!items.length) return null;
  return (
    <div role="group" aria-label="Claude のサブスクの枠" className="flex items-center gap-3 overflow-x-auto border-b border-line px-4 py-1.5 text-[11px] text-mute">
      <span className="flex-none">Claude</span>
      {items.map((it) => {
        const reset = resetIn(it.resets_at);
        return (
          <div key={it.key} className="flex min-w-[6.5rem] flex-1 items-center gap-1.5" title={reset || undefined}>
            <span className="flex-none">{it.label}</span>
            <div className="h-1.5 min-w-6 flex-1 rounded bg-line">
              <div className="h-1.5 rounded" style={{ width: `${Math.max(2, Math.min(100, it.percent))}%`, background: it.warn ? "#FF8A3D" : "#8FB8FF" }} />
            </div>
            <span className={`flex-none font-mono ${it.warn ? "text-orange-ink" : ""}`}>{Math.round(it.percent)}%</span>
          </div>
        );
      })}
    </div>
  );
}

function HistoryTop({ h }: { h: OlderState }) {
  const c = h.cursor;
  if (!c) return null;
  const cls = "flex min-h-8 items-center justify-center gap-2 text-[11px] text-mute";
  if (h.loading)
    return (
      <div className={cls} role="status">
        <span className="gh-spin inline-block size-3 rounded-full border-2 border-line-2 border-t-ink" aria-hidden="true" />
        前の会話を読み込み中…
      </div>
    );
  if (h.error) return <div className={cls}><button onClick={h.load} className="text-orange-ink underline">読み込めなかった（もう一度）</button></div>;
  if (c.more) return <div className={cls}><button onClick={h.load} className="underline-offset-2 hover:underline">↑ 前の会話を読む</button></div>;
  if (c.capped) return <div className={cls}>ここより前は、まだアプリでは読めない（最新の500件まで）</div>;
  return h.items.length ? <div className={cls}>— ここが会話の始まり —</div> : null;
}

/** ターミナルの表示（開発エージェント）か、会話（Hermes）。一番下にいるときだけ追従する */
export function ViewBody({ who, view, compact = false, outgoing = [], scrollKey = "", history, onChoose }: { who?: AgentProfile; view: SessionView | null; compact?: boolean; outgoing?: Outgoing[]; scrollKey?: string; history?: OlderState; onChoose?: (text: string) => void }) {
  const content = (view?.kind === "terminal" ? view.text + (view.messages?.length ?? 0) : JSON.stringify(view?.kind === "chat" ? view.messages : null)) + outgoing.map((o) => o.key + o.status).join();
  const resetKey = `${scrollKey}|${outgoing.length}`;
  const box = (cls: string, children: ReactNode) => (
    <WhoContext.Provider value={who}>
      <Scroller content={content} resetKey={resetKey} className={cls} onTop={history?.load} prepended={history?.items.length ?? 0}>
        {history && <HistoryTop h={history} />}
        {children}
      </Scroller>
    </WhoContext.Provider>
  );
  // 履歴にまだ載っていない自分の発言は、送信中でも先に吹き出しで出す
  const sending = outgoing.filter((o) => !isDelivered(o, view)).map((o) => <OutgoingBubble key={o.key} o={o} talk={outgoingIsTalk(o.text, view, o.agent, who?.runtime)} compact={compact} />);
  // 送信中・作業中は選択肢を押せない
  const choose = sending.length === 0 && !(view && "working" in view && view.working) ? onChoose : undefined;
  // 送り終えてから返事・作業中が届くまでの間も「考えています…」を出す（画面が止まって見えないように）
  const awaiting = awaitingReply(outgoing, view);
  const thinking = <div className="text-mute"><MiniAmoeba />考えています<Dots /></div>;
  if (!view && sending.length === 0) return <Skeleton />;
  if (!view) return box("flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto p-3.5 font-sans", <>{sending}{awaiting && <div className="font-mono text-[12.5px]">{thinking}</div>}</>);
  if (view.kind === "terminal") {
    // 会話の記録が無い（古い）セッションで止まっていれば、案内だけ
    if (!view.alive && !view.messages?.length)
      return box(
        "flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto p-3.5 font-sans",
        <>
          <div className="text-[12.5px] text-mute">（このセッションは止まっている。送ると再開する）</div>
          {sending}
        </>,
      );
    const blocks = parseTerminal(view.text);
    if (view.messages) {
      // 会話（発言と返事）を主役にして、画面から取った「今やってること」は作業中だけ下に小さく出す
      const known = new Set(view.messages.map((m) => m.id));
      const all = [...((history?.items ?? []) as ChatMessage[]).filter((m) => !known.has(m.id)), ...view.messages];
      const msgs = compact ? all.slice(-6) : all;
      const activity = view.alive && view.working ? blocks.filter((b) => b.kind === "tool" || b.kind === "status").slice(-3) : [];
      return box(
        "flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 font-mono text-[12.5px] leading-relaxed",
        <>
          {msgs.length === 0 && <div className="text-mute">まだ何も話していない</div>}
          {msgs.map((m, i) => (
            <ChoiceScope key={m.id} {...choiceState(msgs, i, (x) => x.author === "owner", (x) => x.content, choose)}>
              <ChatMessageView m={m} first={i === 0 || msgs[i - 1].author === "owner"} />
            </ChoiceScope>
          ))}
          {sending.length > 0 && <div className="flex flex-col gap-2.5 font-sans">{sending}</div>}
          {view.approval && <ApprovalBar a={view.approval} />}
          {activity.length > 0 && <div className="flex flex-col gap-1.5 font-sans">{activity.map((b, i) => <TermBlockView key={`a${i}`} b={b} compact />)}</div>}
          {view.alive && view.working && activity.length === 0 && <div className="text-mute"><MiniAmoeba />作業中<Dots /></div>}
          {!(view.alive && view.working) && !view.approval && awaiting && thinking}
          {!view.alive && !awaiting && <div className="text-[11.5px] text-mute">（このセッションは止まっている。送ると再開する）</div>}
        </>,
      );
    }
    return box(
      "flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto p-3.5 font-sans",
      <>
        {(compact ? blocks.slice(-6) : blocks).map((b, i) => <TermBlockView key={i} b={b} compact={compact} />)}
        {view.approval && <ApprovalBar a={view.approval} />}
        {sending}
      </>,
    );
  }
  const all = [...((history?.items ?? []) as HermesMessage[]), ...view.messages];
  const msgs = compact ? all.slice(-4) : all;
  // 送った発言がまだ記録に載っていなくても、送った時点で直前の塊は畳む
  const live = sending.length ? -1 : liveStepsIndex(msgs);
  return box(
    "flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 font-mono text-[12.5px] leading-relaxed",
    <>
      {msgs.length === 0 && <div className="text-mute">まだ何も話していない</div>}
      {msgs.map((m, i) =>
        m.role === "steps" ? (
          <StepsView key={i} steps={m.steps ?? []} compact={compact} live={i === live} />
        ) : m.notice ? (
          <NoticeView key={i} text={m.text} compact={compact} from={m.noticeFrom} />
        ) : m.role === "user" ? (
          <div key={i} className={BUBBLE}><Linkify text={m.text} />{m.media && <MediaList items={m.media} />}</div>
        ) : (
          <ChoiceScope key={i} {...choiceState(msgs, i, (x) => x.role === "user", (x) => x.text, choose)}><Reply first={i === 0 || msgs[i - 1].role === "user"}><RichText text={m.text} />{m.media && <MediaList items={m.media} />}</Reply></ChoiceScope>
        ),
      )}
      {sending.length > 0 && <div className="flex flex-col gap-2.5 font-sans">{sending}</div>}
      {view.approval ? <ApprovalBar a={view.approval} /> : (view.working || awaiting) && thinking}
      {view.queued?.map((q, i) => (
        <div key={`q${i}`} className="flex max-w-[88%] flex-col items-end gap-1 self-end md:max-w-[70%]">
          <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-dashed border-line-2 px-3 py-2 font-sans text-[13px] leading-relaxed text-ink opacity-70"><Linkify text={q} /></div>
          <span className="font-sans text-[10.5px] text-mute">順番待ち（今の作業が終わったら送ります）</span>
        </div>
      ))}
      {view.error && <div className="text-orange-ink">⚠ {view.error}</div>}
    </>,
  );
}
