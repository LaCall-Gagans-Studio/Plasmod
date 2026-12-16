import { IconButton } from "./sheet";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { ing } from "./dots";
import { type AgentProfile, type Card, type CardOption, DEFAULT_TEAMS, type Snapshot, type SnoozeKind, type Team, teamOfProfile } from "../shared/types";
import { act, ActFailed, hideCard, isHiddenCard, markSeen, refreshSnapshot, unhideCard } from "./api";
import { submit } from "./outbox";
import { useAgents } from "./session-data";
import { TaskBadges, refsIn } from "./badges";
import { MicButton } from "./speech";
import { UploadBar } from "./upload";
import { Avatar, Icon, ago, profileOf } from "./ui";
import { SendTo } from "./SendTo";
import { CopyRef, toast, useLongPress } from "./touch";
import { AmoebaLoader } from "./loading";
import { ownerName } from "./identity";

const TONE: Record<CardOption["tone"], string> = {
  primary: "bg-approve text-on-approve border-transparent",
  default: "border-line-2 text-ink",
  muted: "border-transparent bg-chip text-ink-2",
  quiet: "border-line text-mute",
  danger: "border-red-line text-red-ink",
};

const BADGE: Record<string, string> = {
  permission: "bg-orange-soft text-orange-ink",
  blocked: "bg-orange-soft text-orange-ink",
  review: "bg-lime-soft text-lime-ink",
  triage: "bg-blue-soft text-blue",
  note: "bg-blue-soft text-blue",
  confirm: "bg-blue-soft text-blue",
  reply: "bg-blue-soft text-blue",
  todo: "bg-blue-soft text-blue",
};

const SOURCE: Record<string, string> = { mail: "メール", beeper: "Beeper", ops: "ops", imported: "タスク" };

const DOT: Record<Card["kind"], string> = {
  permission: "var(--color-ring-orange)",
  blocked: "var(--color-ring-orange)",
  review: "var(--color-ring-lime)",
  triage: "#8FB8FF",
  note: "#8FB8FF",
  confirm: "#B8A1FF",
  reply: "#B8A1FF",
  todo: "#B8A1FF",
};
const MAX_DOTS = 14;

/** 残りの BackLog（このカードを含む）。1枚＝1つの印で、色はカードの種類（ホームの輪と同じ）。今のカードは大きく */
function Remaining({ cards, current }: { cards: Card[]; current: string }) {
  const n = cards.length;
  const isCurrent = cards.some((c) => c.key === current);
  const shown = cards.slice(0, MAX_DOTS);
  return (
    <div className="flex items-center gap-2.5 px-4 pt-[max(env(safe-area-inset-top),14px)]" role="status" aria-label={isCurrent ? `残り ${n} 枚（このカードを含む）` : `BackLog ${n} 枚`}>
      <div className="flex min-w-0 flex-1 items-center gap-1" aria-hidden="true">
        {shown.map((c) => (
          <span
            key={c.key}
            className={`flex-none rounded-full transition-all duration-300 ${c.key === current ? "h-2.5 w-5" : "size-2"}`}
            style={{ background: DOT[c.kind], outline: c.key === current ? "2px solid var(--color-ink)" : undefined, outlineOffset: 1 }}
          />
        ))}
        {n > MAX_DOTS && <span className="flex-none text-[11px] text-mute">+{n - MAX_DOTS}</span>}
      </div>
      <span className="flex-none text-xs font-bold tabular-nums text-ink-2">{isCurrent ? (n === 1 ? "これで最後" : `残り ${n} 枚`) : n ? `BackLog ${n} 枚` : "BackLog なし"}</span>
    </div>
  );
}

/** カードが無いとき: 次の BackLog があればそこへ、無ければチャットへ */
function NextOrHome({ snap }: { snap: Snapshot }) {
  const first = snap.cards[0];
  return first ? (
    <a href={`#/card/${encodeURIComponent(first.key)}`} className="rounded-pill bg-ink px-5 py-3 text-sm font-bold text-paper no-underline">次のカードへ（残り {snap.cards.length} 枚）</a>
  ) : (
    <a href="#/" className="rounded-pill border border-line-2 px-5 py-3 text-sm">チャットへ</a>
  );
}

/** エージェントとの相談の最初のメッセージ: カードの中身と、オーナーのひとこと */
export function talkText(card: Card, note: string): string {
  const meta = [
    `種類: ${card.statusLabel}`,
    card.source ? `元: ${card.source}${card.ref ? ` ${card.ref}` : ""}` : card.ref ? `元: ${card.ref}` : "",
    card.url ? `リンク: ${card.url}` : "",
    card.taskId ? `カンバン: ${card.taskId}` : "",
    card.appTaskId ? `タスク: #${card.appTaskId}（Plasmod）` : card.recordRef ? `タスク: ${card.recordRef}（Plasmod）` : "",
  ].filter(Boolean);
  return [
    // 1行目がセッションの題名になる（Hermes は先頭60字、開発エージェントはセッション名）。あとで一覧から探せるようにカードの題名を先頭に
    `${card.title.replace(/\s+/g, " ").trim()}（相談）`,
    "Plasmod のカードについて相談したいです。まだ判断はしていません（カードは残してあります）。",
    meta.join("\n"),
    card.body ? `---\n${card.body}\n---` : "",
    note.trim() ? `${ownerName()}から: ${note.trim()}` : "どう判断するのがよいか、意見をください。",
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 8000);
}

/**
 * 話し相手の並び: このカードの担当（コメントが届く相手）→ 既定の AI（任せたいときもここから頼み、振り分けてもらう）
 * → カードを渡した先 → ほかのエージェント。同じ名前は1つにまとめる。設定のチームで「仕事を任せられる」を切った人は、担当でなければ出さない
 */
export function talkTargets(snapAgents: AgentProfile[], available: { id: string }[], card: Card, teams: Team[] = DEFAULT_TEAMS): AgentProfile[] {
  const ids = [card.agent, "default", card.delegate, ...available.map((a) => a.id)].filter((x): x is string => !!x && x !== "me");
  const out: AgentProfile[] = [];
  for (const id of ids) {
    const p = profileOf(snapAgents, id);
    // 「仕事を任せられる」でないチーム（設定）の人は出さない。ただしこのカードの担当は、コメントの宛先なので残す
    if (id !== card.agent && !teamOfProfile(p, teams).delegable) continue;
    if (!out.some((o) => o.id === p.id || o.name === p.name)) out.push(p);
  }
  return out;
}

const SNOOZES: { id: SnoozeKind; label: string }[] = [
  { id: "3h", label: "3時間" },
  { id: "morning", label: "明日の朝" },
  { id: "week", label: "来週" },
];
const laterOption = (card: Card) => card.options.find((o) => o.id === "later");

/** 下の1列（あとで・完了・不要）に並べる選択肢。並びはこの順で、中央の「完了」だけを光らせる */
const BOTTOM_RANK: Record<string, number> = { later: 0, ok: 1, complete: 1, done: 1, dismiss: 2, archive: 2 };
const isDoneOption = (o: CardOption) => BOTTOM_RANK[o.id] === 1;
/** 選択肢を、上に積むもの（AI の選択肢など）と下の1列に分ける */
export function splitOptions(options: CardOption[]): { main: CardOption[]; bottom: CardOption[] } {
  return {
    main: options.filter((o) => !(o.id in BOTTOM_RANK)),
    bottom: options.filter((o) => o.id in BOTTOM_RANK).sort((x, y) => BOTTOM_RANK[x.id] - BOTTOM_RANK[y.id]),
  };
}

/** 下の1列の1つ分。「完了」は黄色に光らせる。「あとで」は長押しで、伏せる長さを選べる */
function BottomOption({ o, busy, onChoose, onLong }: { o: CardOption; busy: boolean; onChoose: () => void; onLong?: () => void }) {
  const press = useLongPress(() => onLong?.());
  const glow = isDoneOption(o);
  return (
    <button
      {...(onLong ? press : {})}
      disabled={busy}
      onClick={onChoose}
      title={o.hint}
      className={`gh-nocallout flex min-h-[52px] items-center justify-center rounded-pill border px-2 text-[15px] font-bold disabled:opacity-50 ${
        glow
          ? "border-transparent bg-approve text-on-approve shadow-[0_0_18px_3px_color-mix(in_srgb,var(--color-approve)_55%,transparent)]"
          : "border-line text-mute"
      }`}
    >
      {o.label}
    </button>
  );
}

export function CardView({ snap, cardKey }: { snap: Snapshot | null; cardKey: string }) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  /** 話す相手（コメント欄の顔を押すと切り替わる）。0 はこのカードの担当 */
  const [who, setWho] = useState(0);
  const available = useAgents().filter((a) => a.available);
  /** 添付を送っている間の進み具合 */
  const [uploading, setUploading] = useState<{ files: File[]; ratio: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  // 書いた分だけ欄を伸ばす（上限は CSS の max-h。そこから先は中で送る）
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  const [busy, setBusy] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);
  /** 「直接指示」で開くコメント欄。書きかけがあるうちは閉じない */
  const [directOpen, setDirectOpen] = useState(false);
  // 開いたら入力欄へ（閉じている間は inert なので、開いた描画のあとで）
  useEffect(() => {
    if (!directOpen) return;
    // 押した操作の後始末（ボタンへのフォーカス）が終わってから入力欄へ
    const t = setTimeout(() => area.current?.focus({ preventScroll: true }), 60);
    return () => clearTimeout(t);
  }, [directOpen]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /** 押したら、もう判断済みだった */
  const [stale, setStale] = useState(false);

  // 伏せているカードも開ける（並びは BackLog のあと）
  const cards = [...(snap?.cards ?? []), ...(snap?.snoozed ?? [])];
  const idx = cards.findIndex((c) => c.key === cardKey);
  const card = idx >= 0 ? cards[idx] : null;

  useEffect(() => {
    setText("");
    setFiles([]);
    setError(null);
    setDone(null);
    setStale(false);
    setDirectOpen(false);
  }, [cardKey]);

  // 判断のあと次のカードへ移るとき、その時点の一覧で選ぶ（setTimeout の中で古い一覧を見ない）
  const snapRef = useRef(snap);
  snapRef.current = snap;

  const present = !!card;
  useEffect(() => {
    if (present) markSeen(cardKey);
  }, [cardKey, present]);

  /** 一覧を取り直しても無かったカード（ok=取り直しがサーバーから取れたか） */
  const [gone, setGone] = useState<{ key: string; ok: boolean }>({ key: "", ok: false });
  const haveSnap = !!snap;
  useEffect(() => {
    if (!haveSnap || present || isHiddenCard(cardKey)) return;
    let alive = true;
    void refreshSnapshot().then((ok) => alive && setGone({ key: cardKey, ok }));
    return () => {
      alive = false;
    };
  }, [cardKey, haveSnap, present]);
  // 取り直した一覧にも無い: 次のカードへ（履歴は積まない。戻るで無いカードに戻らない）
  useEffect(() => {
    if (present || gone.key !== cardKey || !gone.ok || done || stale || isHiddenCard(cardKey)) return;
    toast("そのカードは、もう判断済みでした");
    location.replace(nextHref());
  }, [present, gone, cardKey]);

  /**
   * 判断したあとに開くカード: 今のカードの次（3枚目を判断したら、繰り上がった新しい3枚目＝前の4枚目）。
   * 最後のカードなら1つ前、無ければチャットへ。伏せたカードは BackLog のあとに並ぶ
   */
  const nextHref = (key = cardKey) => {
    const s = snapRef.current;
    const list = [...(s?.cards ?? []), ...(s?.snoozed ?? [])];
    const i = list.findIndex((c) => c.key === key);
    const after = i < 0 ? list : [...list.slice(i + 1), ...list.slice(0, i).reverse()];
    // 伏せたカードには飛ばない（BackLog が残っていれば BackLog を先に）
    const live = new Set((s?.cards ?? []).map((c) => c.key));
    const pick = after.find((c) => live.has(c.key)) ?? null;
    return pick ? `#/card/${encodeURIComponent(pick.key)}` : "#/";
  };
  const next = () => {
    location.hash = nextHref();
  };

  const choose = async (o: CardOption, snooze?: SnoozeKind) => {
    if (o.needsText && !text.trim()) {
      setDirectOpen(true);
      setError("返事を書いてから選んでください");
      return;
    }
    setError(null);
    const z = SNOOZES.find((x) => x.id === snooze);
    // 添付が無ければ、返事を待たずにすぐ次のカードへ（送るのは裏で。失敗したらカードを列に戻して知らせる）
    if (!files.length) {
      const key = cardKey;
      const title = card?.title ?? "";
      const note = text;
      const to = nextHref(key);
      if (o.id !== "later") hideCard(key);
      location.hash = to;
      toast(z ? `${z.label}まで伏せた` : `「${o.label}」で返した`);
      act(key, o.id, note, [], undefined, snooze)
        .then(() => refreshSnapshot())
        .catch((e) => {
          refreshSnapshot();
          // 別の端末・通知のボタンで、もう判断されていた: そのまま
          if (e instanceof ActFailed && e.status === 404) return;
          unhideCard(key);
          toast(`「${title.slice(0, 20)}」を送れませんでした: ${e instanceof Error ? e.message : String(e)}`, "error");
        });
      return;
    }
    setBusy(true);
    try {
      setUploading({ files, ratio: 0 });
      await act(cardKey, o.id, text, files, (ratio) => setUploading({ files, ratio }), snooze);
      if (z) toast(`${z.label}まで伏せた`);
      else toast(`「${o.label}」で返した`);
      const to = nextHref();
      // 「あとで」は伏せたカードの列に移るので、畳まずに取り直すだけ
      if (o.id !== "later") hideCard(cardKey);
      refreshSnapshot();
      location.hash = to;
    } catch (e) {
      if (e instanceof ActFailed && e.status === 404) {
        // 別の端末・通知のボタンで、もう判断されていた。エラーにせず畳んで次へ
        const to = nextHref();
        hideCard(cardKey);
        refreshSnapshot();
        setStale(true);
        setTimeout(() => (location.hash = to), 900);
      } else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setUploading(null);
    }
  };

  /** 判断せずに前後のカードへ（端まで行ったら反対の端へ）。履歴を積まないので、戻るでカードの列を出られる */
  const canMove = cards.length > 1 && !busy && !done;
  const move = (d: 1 | -1) => {
    if (!canMove || idx < 0) return;
    location.replace(`#/card/${encodeURIComponent(cards[(idx + d + cards.length) % cards.length].key)}`);
  };
  /** 本文の左右を押すと移動。リンクや入力欄・文字を選んでいるとき、書きかけがあるときは動かない */
  const tapSide = (e: MouseEvent<HTMLDivElement>) => {
    if (text.trim() || files.length) return;
    if (e.target instanceof Element && e.target.closest("a, button, input, textarea, label, select")) return;
    if (getSelection()?.toString()) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    if (x < 0.34) move(-1);
    else if (x > 0.66) move(1);
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  // キーボードの ← →
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowLeft") moveRef.current(-1);
      else if (e.key === "ArrowRight") moveRef.current(1);
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);

  const addFiles = (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    const big = picked.find((f) => f.size > 100 * 1024 * 1024);
    if (big) return setError(`${big.name} は 100MB を超えている`);
    setError(null);
    setFiles((x) => [...x, ...picked].slice(0, 10));
  };

  /** 選んだ相手との相談を始める（カードの中身が最初のメッセージ。カードは残る）。添付も一緒に渡す */
  const startTalk = (agentId: string) => {
    if (!card) return;
    setBusy(true);
    const sentTalk = submit(agentId, null, talkText(card, text), files);
    location.hash = `#/session/${agentId}/new`;
    void sentTalk.then((sid) => sid && location.replace(`#/session/${agentId}/${encodeURIComponent(sid)}`));
  };

  if (!snap) {
    return <AmoebaLoader />;
  }

  // 無いカードを開いても行き止まりの画面にしない。まず今の一覧を取り直し（前回の写しが古いだけかもしれない）、
  // それでも無ければ判断済み。次のカード（無ければホーム）へ静かに移る
  if (!card && !done && !stale && !isHiddenCard(cardKey) && gone.key !== cardKey) return <AmoebaLoader />;

  if (!card) {
    return (
      <div className="mx-auto flex h-full max-w-[520px] flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-mute">{done ? `「${done}」で返しました` : stale ? "このカードは、もう判断済みでした。次へ移ります" : "このカードは判断済みか、もう無くなっています。"}</p>
        {!done && !stale && <NextOrHome snap={snap} />}
      </div>
    );
  }

  const p = profileOf(snap!.agents, card.agent);
  const targets = talkTargets(snap!.agents, available, card, snap!.teams ?? DEFAULT_TEAMS);
  const to = targets[who % Math.max(targets.length, 1)] ?? p;
  /** 添付はカンバンのカードにだけ付けられる */
  const canAttach = !!card.taskId;
  const { main, bottom } = splitOptions(card.options);
  const commentOpen = directOpen || !!text.trim() || files.length > 0;
  return (
    <div className="mx-auto flex h-full max-w-[520px] flex-col md:max-w-[760px] lg:grid lg:max-w-[1180px] lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-[auto_auto_minmax(0,1fr)] lg:gap-x-10">
      <div className="lg:col-span-2"><Remaining cards={snap.cards} current={card.key} /></div>
      <div className="flex items-center gap-2.5 px-4 py-3 lg:col-span-2">
        <Avatar p={p} size={34} />
        <div className="flex flex-col">
          <div className="text-sm font-bold">{p.name}</div>
          <div className="text-xs text-mute">{ago(card.createdAt)}{card.taskId ? ` · ${card.taskId}` : ""}{card.snoozedUntil ? ` · あとで（${new Date(card.snoozedUntil).getHours()}:${String(new Date(card.snoozedUntil).getMinutes()).padStart(2, "0")} まで伏せ中）` : ""}</div>
        </div>
        <div className="ml-auto flex flex-none items-center">
          {cards.length > 1 && (
            <>
              <button onClick={() => move(-1)} disabled={!canMove} aria-label="前のカードへ（判断はしない）" className="flex size-11 items-center justify-center text-[22px] leading-none text-ink-2 disabled:opacity-30">‹</button>
              <button onClick={() => move(1)} disabled={!canMove} aria-label="次のカードへ（判断はしない）" className="flex size-11 items-center justify-center text-[22px] leading-none text-ink-2 disabled:opacity-30">›</button>
            </>
          )}
          <a href="#/" aria-label="閉じる" className="flex size-11 items-center justify-center"><Icon name="close" /></a>
        </div>
      </div>

      <div onClick={tapSide} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden px-[22px] pt-4 [overflow-wrap:anywhere] lg:pb-8">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-pill px-3 py-1 text-xs font-bold ${BADGE[card.kind]}`}>{card.statusLabel}</span>
          <span className="flex flex-wrap items-center gap-1.5"><TaskBadges ids={refsIn(card.title, card.body, card.ref ?? "")} /></span>
          {(card.appTaskId ?? card.recordTaskId) && (
            <a
              href={`#/todo/${card.appTaskId ?? card.recordTaskId}`}
              title="タスクを開く（期日・プロジェクト・親子・記録）"
              className="ml-auto flex items-center gap-1 rounded-pill border border-line-2 px-3 py-1 font-mono text-xs text-ink-2 no-underline hover:border-ink"
            >
              {card.recordRef ? <CopyRef text={card.recordRef} /> : `#${card.appTaskId ?? card.recordTaskId}`}
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
            </a>
          )}
        </div>
        {card.parent && (
          <a href={`#/todo/${card.parent.id}`} className="-mt-2 flex min-w-0 items-center gap-1.5 text-[12.5px] text-mute no-underline hover:text-ink">
            <span className="flex-none">↑</span>
            <span className="flex-none font-mono">{card.parent.ref ? <CopyRef text={card.parent.ref} /> : `#${card.parent.id}`}</span>
            <span className="truncate">{card.parent.title}</span>
            <span className="flex-none">の子</span>
          </a>
        )}
        <h1 className="m-0 text-[26px] font-bold leading-snug">{card.title}</h1>
        {(card.ref || card.url || card.source) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
            {card.source && <span className="rounded-pill bg-chip px-2.5 py-1 font-mono">{SOURCE[card.source] ?? card.source}</span>}
            {card.ref && <span className="rounded-pill border border-line px-2.5 py-1 font-mono">{card.ref}</span>}
            {card.url && <IconButton name="external" label="元を開く" href={card.url} external tone="chip" size={16} className="text-blue" />}
          </div>
        )}
        {card.proposals && card.proposals.length > 0 && (
          <div className="flex flex-col gap-1 rounded-xl border border-lime-line bg-lime-soft px-3 py-2.5 text-[13px]">
            <span className="text-[11px] font-semibold text-lime-ink">{p.name}の提案</span>
            <span className="font-bold">{card.proposals.join(" ／ ")}</span>
          </div>
        )}
        {card.body && (
          <p className={`m-0 whitespace-pre-wrap text-[15px] leading-7 text-ink-2 ${card.kind === "permission" ? "font-mono text-[13px]" : ""}`}>
            {card.body}
          </p>
        )}
      </div>

      {/* 広い画面: 返事と選択肢は右の列（本文を読みながら選べる） */}
      <div className="flex flex-col gap-2.5 p-4 pb-[max(env(safe-area-inset-bottom),18px)] lg:self-start lg:pt-4">
        {error && <div className="rounded-xl bg-orange/10 px-3 py-2 text-sm text-orange-ink" role="alert">{error}</div>}
        {uploading && <div className="px-2"><UploadBar ratio={uploading.ratio} files={uploading.files} /></div>}
        {done ? (
          <div className="flex min-h-[52px] items-center justify-center rounded-pill bg-lime-soft text-[15px] font-bold text-lime-ink">
            「{done}」で{p.name}に返しました
          </div>
        ) : (
          <>
            {main.map((o) => (
              <button
                key={o.id}
                disabled={busy}
                onClick={() => choose(o)}
                className={`flex min-h-[52px] flex-col items-center justify-center rounded-pill border py-1.5 text-[15px] font-bold disabled:opacity-50 ${TONE[o.tone]}`}
              >
                {o.label}
                {o.hint && <span className="text-[11px] font-normal opacity-70">{o.hint}</span>}
              </button>
            ))}
        {!done && (
          <div className="flex flex-col">
            {/* 直接指示: 押すとコメント欄が開く（書きかけがあるうちは開いたまま） */}
            <button
              type="button"
              onClick={() => {
                if (commentOpen && !text.trim() && !files.length) setDirectOpen(false);
                else setDirectOpen(true);
              }}
              aria-expanded={commentOpen}
              aria-controls="card-direct"
              disabled={busy}
              className={`flex min-h-[52px] items-center justify-center gap-2 rounded-pill border text-[15px] font-bold transition-colors duration-200 disabled:opacity-50 ${commentOpen ? "border-ink text-ink" : "border-line-2 text-ink-2"}`}
            >
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z" /></svg>
              直接指示
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true" className={`transition-transform duration-300 motion-reduce:transition-none ${commentOpen ? "rotate-180" : ""}`}><path d="M6 9l6 6 6-6" /></svg>
            </button>
            <div
              id="card-direct"
              inert={!commentOpen}
              className={`grid transition-[grid-template-rows,opacity,margin,visibility] duration-300 ease-out motion-reduce:transition-none ${commentOpen ? "visible mt-2 grid-rows-[1fr] opacity-100" : "invisible mt-0 grid-rows-[0fr] opacity-0"}`}
            >
              <div className="min-h-0 overflow-hidden px-px py-px">
                <div className={`flex flex-col gap-1.5 transition-transform duration-300 ease-out motion-reduce:transition-none ${commentOpen ? "translate-y-0" : "-translate-y-2"}`}>
            {files.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {files.map((f, i) => (
                  <span key={`${f.name}${i}`} className="flex max-w-full items-center gap-1 rounded-pill border border-line-2 py-1 pl-2.5 pr-1 text-xs">
                    <span className="truncate">{f.name}</span>
                    <button onClick={() => setFiles((x) => x.filter((_, j) => j !== i))} aria-label={`${f.name} を外す`} className="flex size-6 items-center justify-center rounded-full text-mute">×</button>
                  </span>
                ))}
              </div>
            )}
            {/* コメント: 改行できる欄。書くほど縦に伸びる（長くなったら中で送る）。⌘/Ctrl+Enter で送る */}
            <div className="flex flex-col rounded-[22px] border border-line-2 focus-within:border-ink">
              <SendTo
                p={to}
                size={44}
                className="px-3 pt-3"
                onSwitch={targets.length > 1 ? () => setWho((x) => (x + 1) % targets.length) : undefined}
                disabled={busy}
                hint="矢印で話し始める。コメントを書けば、一緒に伝わる"
              />
              <label className="flex min-w-0">
                <span className="sr-only">コメント</span>
                <textarea
                  ref={area}
                  value={text}
                  rows={1}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && !busy) {
                      e.preventDefault();
                      startTalk(to.id);
                    }
                  }}
                  placeholder="コメントを書く…（改行できます）"
                  className="max-h-[40vh] min-h-[44px] min-w-0 flex-1 resize-none bg-transparent px-4 pb-1 pt-3 text-sm leading-6 text-ink outline-none placeholder:text-mute"
                />
              </label>
              <div className="flex items-center gap-1 px-1.5 pb-1.5">
                {canAttach && (
                  <button onClick={() => picker.current?.click()} aria-label="ファイルを添える" className="flex size-10 flex-none items-center justify-center rounded-full text-mute hover:text-ink">
                    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5 5 0 01-7.1-7.1l8.6-8.6a3.3 3.3 0 014.7 4.7l-8.6 8.6a1.7 1.7 0 01-2.4-2.4l7.9-7.9" /></svg>
                  </button>
                )}
                <input ref={picker} type="file" multiple className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
                <MicButton onText={(t) => setText((x) => x + t)} />
                <span className="flex-1" />
                {text.includes("\n") && <span className="pr-1 text-[11px] tabular-nums text-mute">{text.split("\n").length} 行</span>}
                <button
                  onClick={() => startTalk(to.id)}
                  disabled={busy}
                  aria-label={`${to.name}と話す（カードは残る）`}
                  title={`${to.name}と話す（⌘/Ctrl+Enter）。書いたコメントがあれば、一緒に伝わる`}
                  className="flex size-10 flex-none items-center justify-center rounded-full bg-approve text-on-approve disabled:opacity-50"
                >
                  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </button>
              </div>
            </div>
                </div>
              </div>
            </div>
          </div>
        )}
            {/* 下の1列: あとで・完了・不要。完了を中央で黄色に光らせる */}
            {bottom.length > 0 && (
              <div className={`grid gap-2 ${bottom.length >= 3 ? "grid-cols-3" : bottom.length === 2 ? "grid-cols-2" : "grid-cols-1"}`}>
                {bottom.map((o) => (
                  <BottomOption key={o.id} o={o} busy={busy} onChoose={() => choose(o)} onLong={o.id === "later" ? () => setLaterOpen(true) : undefined} />
                ))}
              </div>
            )}
            {laterOpen && laterOption(card) && (
              <div className="gh-toast flex gap-2" role="group" aria-label="伏せる長さ">
                {SNOOZES.map((z) => (
                  <button
                    key={z.id}
                    disabled={busy}
                    onClick={() => {
                      setLaterOpen(false);
                      void choose(laterOption(card)!, z.id);
                    }}
                    className="min-h-11 flex-1 rounded-pill border border-line-2 text-[13.5px] font-semibold text-ink-2 disabled:opacity-50"
                  >
                    {z.label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
