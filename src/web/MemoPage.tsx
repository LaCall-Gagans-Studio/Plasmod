// メモの編集画面
import { Glyph, useConfirm } from "./sheet";
import { BusyVeil, ing } from "./dots";
import { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useRef, useState } from "react";
import { memoLinkText, memoRef } from "../shared/memo-ref";
import type { Memo, MemoEvent, MemoList, MemoSummary } from "../shared/types";
import { insertAtCursor, insertMarkdown, setAuthorship } from "./live-preview";
import { attribute } from "./memo-authorship";
import { MicButton } from "./speech";
import { Icon, ago } from "./ui";
import { json, AliasIcon, FolderIcon, TagIcon } from "./memo-light";
import { E2eeIcon, LockIcon, SecretBadges } from "./memo-badge";
import { AliasField, TagField, ProjectField, BodyEditor, MdInsertButton } from "./memo-fields";
import { hashQuery, listHref } from "./Memos";
import { MemoLink } from "./pjmenus";
import { Skeleton } from "./loading";
import { memoList, memoSync } from "./memo-db";
import { CopyRef, toast } from "./touch";
import { lookupIssue } from "./badges";
import { claudeName, ownerName } from "./identity";
import { CLAUDE_AGENT } from "../shared/types";
import * as vault from "./memo-vault";
import { SetupSheet, Sheet, UnlockPanel, secretWarning, useUnlocked } from "./SecretMemo";
import { t } from "./i18n";

/** 広い画面（lg 以上）でメモの左に出す一覧。同じプロジェクトのメモに切り替えられる（「すべて」にも） */
function MemoSidePane({ current, project }: { current: number | null; project: string | null }) {
  const [scope, setScope] = useState<"project" | "all">("project");
  const [q, setQ] = useState("");
  const [list, setList] = useState<MemoSummary[] | null>(null);
  const [tick, setTick] = useState(0);
  const useProject = scope === "project" && !!project;
  useEffect(() => {
    const p = new URLSearchParams();
    if (useProject) p.set("project", project!);
    if (q.trim()) p.set("q", q.trim());
    const t = setTimeout(() => {
      fetch(`/api/memos?${p}`)
        .then((r) => json<MemoList>(r))
        .then((l) => setList(l.memos))
        .catch(() => setList([]));
    }, q ? 200 : 0);
    return () => clearTimeout(t);
  }, [useProject, project, q, current, tick]);
  return (
    <aside className="hidden w-[300px] flex-none flex-col border-r border-line bg-panel-2 lg:flex 2xl:w-[340px]" aria-label="メモの一覧">
      <div className="flex items-center gap-2 px-3 pb-2 pt-[max(env(safe-area-inset-top),14px)]">
        <a href="#/memos" className="flex-1 truncate text-[13px] font-bold text-ink no-underline">{useProject ? project : "すべてのメモ"}</a>
        {project && (
          <button onClick={() => setScope(scope === "project" ? "all" : "project")} className="flex-none rounded-pill border border-line px-2 py-0.5 text-[11px] text-mute hover:text-ink">
            {scope === "project" ? "すべて" : project}
          </button>
        )}
        <a href={project ? `#/memo/new?${new URLSearchParams({ project })}` : "#/memo/new"} aria-label="新しいメモ" className="flex size-7 flex-none items-center justify-center rounded-full bg-ink text-paper no-underline">
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        </a>
      </div>
      <div className="px-3 pb-2">
        <label className="flex h-8 items-center gap-2 rounded-md bg-chip px-2.5 text-mute">
          <Icon name="search" size={13} />
          <span className="sr-only">メモを探す</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="探す" className="w-full min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-mute" />
        </label>
      </div>
      <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto px-1.5 pb-4">
        {list?.length === 0 && <li className="px-2 py-2 text-[12.5px] text-mute">ありません</li>}
        {list?.map((m) => (
          <li key={m.id}>
            <MemoLink
              m={m}
              current={m.id === current}
              onChanged={() => setTick((n) => n + 1)}
              className={`flex flex-col rounded-md px-2.5 py-2 no-underline ${m.id === current ? "bg-chip text-ink" : "text-ink-2 hover:bg-chip/60"}`}
            >
              <span className="truncate text-[13px] font-semibold">{m.secret && <><SecretBadges size={12} /> </>}{m.title}</span>
              <span className="flex items-center gap-2 text-[11px] text-mute">
                <span className="min-w-0 flex-1 truncate">{m.excerpt !== m.title ? m.excerpt : ""}</span>
                {memoRef(m.id) && <CopyRef text={memoRef(m.id)!} className="flex-none font-mono text-[10.5px]" />}
                <span className="flex-none tabular-nums">{ago(m.updatedAt)}</span>
              </span>
            </MemoLink>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/** 親にするメモを題で探して選ぶ */
function ParentPicker({ self, onPick, onClose }: { self: number | null; onPick: (id: number) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<MemoSummary[] | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      memoList(new URLSearchParams(q.trim() ? { q: q.trim() } : {}))
        .then((l) => setList(l.memos.filter((m) => m.id !== self && m.id > 0).slice(0, 50)))
        .catch(() => setList([]));
    }, q ? 200 : 0);
    return () => clearTimeout(t);
  }, [q, self]);
  return (
    <div className="fixed inset-0 z-30 flex flex-col justify-end bg-black/40" onClick={onClose}>
      <div className="mx-auto flex max-h-[75vh] w-full max-w-[720px] flex-col rounded-t-2xl bg-panel px-4 pb-[max(env(safe-area-inset-bottom),20px)] pt-3" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="親メモを選ぶ">
        <div className="mx-auto mb-3 h-1 w-10 flex-none rounded-pill bg-line-2" />
        <div className="flex-none pb-2 text-[15px] font-bold">親メモを選ぶ</div>
        <label className="flex h-9 flex-none items-center gap-2 rounded-lg bg-chip px-3 text-mute">
          <Icon name="search" size={15} />
          <span className="sr-only">メモを探す</span>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="題や番号で探す" className="w-full min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-mute" />
        </label>
        <ul className="m-0 mt-2 min-h-0 flex-1 list-none overflow-y-auto p-0">
          {list?.length === 0 && <li className="py-2 text-[12.5px] text-mute">ありません</li>}
          {list?.map((m) => (
            <li key={m.id}>
              <button onClick={() => onPick(m.id)} className="flex min-h-11 w-full items-center gap-2 border-t border-line text-left text-[13.5px]">
                <span className="min-w-0 flex-1 truncate">{m.secret && <><SecretBadges size={12} /> </>}{m.title}</span>
                <span className="flex-none font-mono text-[10.5px] text-mute">{memoRef(m.id)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

type Draft = { title: string; body: string; project: string; tags: string[]; aliases: string[]; headerImage: string };

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error" | "conflict" | "local";

const SAVE_LABEL: Record<SaveState, string> = { local: "端末に保存（同期待ち）", idle: "", dirty: "編集中", saving: "保存中…", saved: "保存済み", error: "保存できませんでした", conflict: "ほかで書き換えられました" };

const HIGHLIGHT_KEY = "plasmod-memo-human-highlight";
const readHighlight = () => {
  try {
    return localStorage.getItem(HIGHLIGHT_KEY) === "1";
  } catch {
    return false;
  }
};

const memoDate = (ms: number) => new Date(ms).toLocaleString("ja-JP", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function MemoPage({ id: initialId }: { id: number | "new" }) {
  // 新規は、最初に保存した時点で番号が付く（画面は作り直さずに続けて書ける）
  const [id, setId] = useState<number | null>(initialId === "new" ? null : initialId);
  const [memo, setMemo] = useState<Memo | null>(null);
  const [draft, setDraft] = useState<Draft | null>(() => {
    if (initialId !== "new") return null;
    const p = hashQuery();
    const link = p.get("link");
    return { title: "", body: link && /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/.test(link) ? `関連: [[${link}]]\n\n` : "", project: p.get("project") ?? "", tags: p.get("tag") ? [p.get("tag")!] : [], aliases: [], headerImage: "" };
  });
  const [save, setSave] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  const [versions, setVersions] = useState<MemoEvent[] | null>(null);
  const [known, setKnown] = useState<MemoList | null>(null);
  // プロジェクトの選択肢はすべてのプロジェクト（タスクの画面と同じ）。メモ一覧の projects は
  // アーカイブ以外のメモがあるものだけなので、それだけだとメモの無いプロジェクトを選べない
  const [allProjects, setAllProjects] = useState<string[]>([]);
  const archived = !!memo?.archivedAt;
  // 秘密（E2EE）: 本文は暗号文でサーバーと端末の写しに置き、平文はこの画面のメモリだけ。鍵が閉じると本文を消す
  const unlocked = useUnlocked();
  const secret = !!memo?.secret;
  const secretRef = useRef(false);
  const memoCur = useRef<Memo | null>(null);
  const [bodyOpen, setBodyOpen] = useState(true);
  const bodyOpenRef = useRef(true);
  const [sheet, setSheet] = useState<null | "setup" | "unlock" | "open">(null);
  /** 時間のかかる操作（E2EE化・非E2EE化）の途中で出す覆いの言葉。null なら出さない */
  const [busy, setBusy] = useState<string | null>(null);
  const locked = secret && !bodyOpen;
  const [mentions, setMentions] = useState<MemoSummary[]>([]);
  const [children, setChildren] = useState<MemoSummary[]>([]);
  const [parentTitle, setParentTitle] = useState<string | null>(null);
  const [parentArchived, setParentArchived] = useState(false);
  const [pickingParent, setPickingParent] = useState(false);
  // #/memo/new?parent=9 から作る子のメモ。最初の保存で親が付く
  const newParent = useRef<number | null>(initialId === "new" ? Number(hashQuery().get("parent")) || null : null);
  const [highlight, setHighlight] = useState(readHighlight);
  const viewRef = useRef<EditorView | null>(null);

  // 保存は1つずつ。書いている間は 0.8 秒止まったら保存する
  const latest = useRef<Draft | null>(draft);
  const [editorKey, setEditorKey] = useState(0);
  const idRef = useRef<number | null>(id);
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedJson = useRef<string>(JSON.stringify(draft));

  const show = useCallback((m: Memo) => {
    setMemo(m);
    memoCur.current = m;
    secretRef.current = !!m.secret;
    const apply = (body: string, open: boolean) => {
      const d = { title: m.title, body, project: m.project ?? "", tags: m.tags, aliases: m.aliases ?? [], headerImage: m.headerImage ?? "" };
      latest.current = d;
      savedJson.current = JSON.stringify(d);
      bodyOpenRef.current = open;
      setBodyOpen(open);
      setDraft(d);
      setEditorKey((k) => k + 1);
    };
    if (!m.secret) return apply(m.body, true);
    // 秘密のメモ: 鍵が開いていれば開く。閉じていれば本文は空のまま（開錠の欄を出す）
    if (!vault.isUnlocked()) return apply("", false);
    vault.decrypt(m.id, m.body).then((b) => apply(b, true), () => apply("", false));
  }, []);

  // 端末の写しをすぐ出す。つながっていて送っていない変更が無ければ、サーバーの版にする
  useEffect(() => {
    if (initialId === "new") return;
    let alive = true;
    void (async () => {
      const local = await memoSync.get(initialId).catch(() => undefined);
      if (alive && local) {
        show(local);
        if (await memoSync.isPending(initialId)) setSave("local");
      }
      try {
        const m = await json<Memo>(await fetch(`/api/memos/${initialId}`));
        if (alive && (await memoSync.adopt(m)) && JSON.stringify(latest.current) === savedJson.current) show(m);
      } catch (e) {
        if (alive && !local) setError(String(e instanceof Error ? e.message : e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [initialId, show]);

  useEffect(() => {
    memoList(new URLSearchParams()).then(setKnown).catch(() => {});
    fetch("/api/projects-settings")
      .then((r) => json<{ projects: { name: string }[] }>(r))
      .then((x) => setAllProjects(x.projects.map((p) => p.name)))
      .catch(() => {});
  }, []);

  // このメモに触れているメモ（本文に [[MEMO-9]] があるもの。自分は除く）。番号が付くまでは無い
  useEffect(() => {
    if (id === null || id < 0) return setMentions([]);
    let alive = true;
    memoList(new URLSearchParams({ q: memoLinkText(id) }))
      .then((l) => alive && setMentions(l.memos.filter((m) => m.id !== id)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id]);

  // 親のメモの題と、子のメモ
  const parentId = memo?.parentId ?? newParent.current;
  useEffect(() => {
    if (!parentId) return setParentTitle(null), setParentArchived(false);
    let alive = true;
    void memoSync.get(parentId).then((m) => alive && setParentArchived(!!m?.archivedAt)).catch(() => {});
    void lookupIssue(`MEMO-${parentId}`).then((b) => alive && setParentTitle(b?.title ?? `MEMO-${parentId}`));
    return () => {
      alive = false;
    };
  }, [parentId]);
  useEffect(() => {
    if (id === null || id < 0) return setChildren([]);
    let alive = true;
    memoList(new URLSearchParams({ parent: String(id) }))
      .then((l) => alive && setChildren(l.memos))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id]);

  const changeParent = async (parent: number | null) => {
    if (idRef.current === null) {
      newParent.current = parent;
      setPickingParent(false);
      return void setMemo((m) => (m ? { ...m, parentId: parent } : m));
    }
    await flush();
    await memoSync.run();
    if (idRef.current < 0 || memoSync.status.offline) return void toast("親を変えるのは、つながっているときにできる", "error");
    try {
      const m = await json<Memo>(await fetch(`/api/memos/${idRef.current}/parent`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parent }) }));
      await memoSync.adopt(m);
      setMemo(m);
      setPickingParent(false);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  // 手書きのハイライト: 履歴から書き分けを作ってエディタに渡す。未保存の入力は、エディタが人のものとして足す
  const editorReady = !!draft;
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!highlight || secretRef.current) return void view.dispatch({ effects: setAuthorship.of(null) });
    let alive = true;
    void (async () => {
      // 番号が付く前のメモは、この端末で手で書いたもの
      const events = id !== null && id > 0 ? await json<MemoEvent[]>(await fetch(`/api/memos/${id}/history`)) : [];
      if (!alive || viewRef.current !== view) return;
      const versions = events.slice().reverse().map((e) => ({ body: e.body, human: e.author === "app" }));
      view.dispatch({ effects: setAuthorship.of(attribute(versions)) });
    })().catch(() => alive && toast("履歴を読めないので、ハイライトできない", "error"));
    return () => {
      alive = false;
    };
  }, [highlight, id, editorKey, archived, editorReady]);

  const toggleHighlight = () => {
    const next = !highlight;
    setHighlight(next);
    setMenu(false);
    try {
      localStorage.setItem(HIGHLIGHT_KEY, next ? "1" : "0");
    } catch {
      // 覚えられないだけ
    }
  };

  // 同期の知らせ: 新しいメモに番号が付いた・両方で変えていた
  useEffect(
    () =>
      memoSync.onEvent((e) => {
        if (e.type === "remap" && e.from === idRef.current) {
          idRef.current = e.to;
          setId(e.to);
          // hashchange を起こさずに URL だけ変える（エディタを作り直さない）
          history.replaceState(null, "", `#/memo/${e.to}`);
        } else if (e.type === "conflict" && e.id === idRef.current) {
          toast("ほかでも変更があったので、こちらの内容はコピーとして残した");
          void memoSync.get(e.id).then((m) => {
            if (!m) return;
            show(m);
            setEditorKey((k) => k + 1);
            setSave("saved");
          });
        }
      }),
    [show],
  );

  // 送り終えたら「保存済み」に
  useEffect(
    () =>
      memoSync.subscribe(() => {
        if (memoSync.status.syncing || idRef.current === null) return;
        void memoSync.isPending(idRef.current).then((p) => {
          if (!p) setSave((s) => (s === "local" ? "saved" : s));
        });
      }),
    [],
  );

  /** 秘密のメモを保存する。本文は暗号化して送り、返ってきた暗号文を写しにする */
  const saveSecret = async (d: Draft): Promise<Memo> => {
    const id = idRef.current;
    const cur = memoCur.current;
    if (id === null || id < 0 || !cur) throw new Error("先にメモを保存してください");
    const body = await vault.encrypt(id, d.body);
    let res: Response;
    try {
      res = await fetch(`/api/memos/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: d.title, body, project: d.project.trim() || null, tags: d.tags, aliases: d.aliases, headerImage: d.headerImage.trim() || null, baseUpdatedAt: cur.updatedAt }) });
    } catch {
      throw new Error("E2EE & Lock のメモは、つながっているときだけ保存できます（書いた内容はこの画面に残っています）");
    }
    const m = await json<Memo>(res);
    await memoSync.adopt(m);
    return m;
  };

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (inflight.current) await inflight.current;
    const d = latest.current;
    if (!d) return;
    if (secretRef.current && !bodyOpenRef.current) return;
    const snapshot = JSON.stringify(d);
    if (snapshot === savedJson.current) return setSave((s) => (s === "dirty" ? "saved" : s));
    if (idRef.current === null && !d.title.trim() && !d.body.trim()) return setSave("idle");
    setSave("saving");
    const run = (async () => {
      try {
        // まず端末に残す。サーバーへは同期で送る（電波が無くても失われない）
        // 秘密のメモは、暗号化してから直接送る（端末の待ち行列に平文も暗号文も置かない）。つながっていないと保存できない
        const m = secretRef.current ? await saveSecret(d) : await memoSync.save(idRef.current, { title: d.title, body: d.body, project: d.project.trim() || null, tags: d.tags, aliases: d.aliases, headerImage: d.headerImage.trim() || null, ...(idRef.current === null ? { parentId: newParent.current } : {}) });
        if (idRef.current === null) {
          idRef.current = m.id;
          setId(m.id);
          history.replaceState(null, "", `#/memo/${m.id}`);
        }
        savedJson.current = snapshot;
        setMemo(m);
        memoCur.current = m;
        setSave(JSON.stringify(latest.current) === snapshot ? (secretRef.current ? "saved" : "local") : "dirty");
        setError(null);
        void memoSync.run();
      } catch (e) {
        setSave((e as { status?: number }).status === 409 ? "conflict" : "error");
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    inflight.current = run;
    await run;
    inflight.current = null;
  }, []);

  const change = (patch: Partial<Draft>) => {
    if (!latest.current || memo?.archivedAt) return;
    // 鍵が閉じている秘密のメモは、本文が空に見えているだけ。保存すると本文を消してしまうので書かせない
    if (secretRef.current && !bodyOpenRef.current) return;
    latest.current = { ...latest.current, ...patch };
    setDraft(latest.current);
    if (save === "conflict") return;
    setSave("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 800);
  };

  // 画面を離れるとき・アプリを裏に回すときは、待たずに保存する
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && void flush();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      void flush();
    };
  }, [flush]);

  // 鍵が閉じたら、画面の本文（平文）を消す。書いた分は、0.8 秒ごとの保存で先に送ってある
  useEffect(() => {
    if (unlocked || !secretRef.current || !bodyOpenRef.current) return;
    const d = latest.current;
    if (d) latest.current = { ...d, body: "" };
    savedJson.current = JSON.stringify(latest.current);
    bodyOpenRef.current = false;
    setBodyOpen(false);
    if (latest.current) setDraft(latest.current);
    setEditorKey((k) => k + 1);
  }, [unlocked]);

  const openBody = async () => {
    const m = memoCur.current;
    if (!m) return;
    try {
      show(await json<Memo>(await fetch(`/api/memos/${m.id}`)));
    } catch {
      show(m);
    }
  };

  /** 「E2EE & Lock」: 鍵の用意（初回はメモパスワードと回復コード）→ 確認 → 本文を暗号化して秘密にする */
  const makeSecret = async () => {
    setMenu(false);
    if (idRef.current === null) return;
    // 保存・同期・鍵束の読み込みで数秒かかることがある。その間、何も起きていないように見えないよう覆いを出す
    setBusy("保存を確かめています…");
    let next: "setup" | "unlock" | "convert" | null = null;
    try {
      await flush();
      await memoSync.run();
      if (idRef.current < 0 || memoSync.status.offline || (await memoSync.isPending(idRef.current))) return void toast("E2EE & Lock は、保存が済んで、つながっているときにかけられる", "error");
      // 送ったあとはサーバーが updatedAt を付け直している。手元の古い版のまま baseUpdatedAt に使うと、誰も触っていなくても 409 になる
      await refreshCur();
      setBusy("鍵を確かめています…");
      const ks = await vault.loadKeyring();
      next = !ks.keyring ? "setup" : !vault.isUnlocked() ? "unlock" : "convert";
    } catch (e) {
      return void toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      // 警告やシートを出す前に覆いを外す
      setBusy(null);
    }
    if (next === "setup" || next === "unlock") return setSheet(next);
    if (next === "convert") await convertToSecret();
  };

  /** 送り終えている写し（サーバーが付けた updatedAt）を memoCur に取り込む。送っていない変更があれば何もしない */
  const refreshCur = async () => {
    const id = idRef.current;
    if (id === null || id < 0) return;
    const m = await memoSync.synced(id).catch(() => undefined);
    // 端末の時計とサーバーの時計は比べない（端末が進んでいても、送り終えた写しが正）
    if (m && m.id === id) memoCur.current = m;
  };

  const convertToSecret = async () => {
    // 開錠・パスワード設定の画面を経由したあとにも、最新の版で
    await refreshCur();
    const id = idRef.current;
    const cur = memoCur.current;
    const d = latest.current;
    if (id === null || id < 0 || !cur || !d) return;
    ask(
      "このメモの本文を暗号化します。\n・題・ヘッダー画像・タグ・プロジェクト・日時は暗号化されません\n・いまの本文は、サーバーの履歴・検索の索引からも消えます（元に戻せません）\n・メモパスワードと回復コードの両方を失うと、本文は戻せません\n・AI（エージェント）には本文を読ませません",
      () => void doConvertToSecret(),
      "暗号化する",
    );
  };

  /** 警告で「暗号化する」を押したあと。警告を開いている間に変わった分を取り込むため、版と本文は押した時点のものを読み直す */
  const doConvertToSecret = async () => {
    await refreshCur();
    const id = idRef.current;
    const cur = memoCur.current;
    const d = latest.current;
    if (id === null || id < 0 || !cur || !d) return;
    setBusy("暗号化しています…");
    try {
      const body = await vault.encrypt(id, d.body);
      const m = await json<Memo>(await fetch(`/api/memos/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: true, body, baseUpdatedAt: cur.updatedAt }) }));
      await memoSync.adopt(m);
      memoCur.current = m;
      secretRef.current = true;
      setMemo(m);
      toast("暗号化した");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const unmakeSecret = async () => {
    setMenu(false);
    const id = idRef.current;
    const cur = memoCur.current;
    const d = latest.current;
    if (id === null || !cur || !d || !bodyOpenRef.current) return;
    ask("E2EE & Lock を外して、本文を暗号化せずに保存します。サーバー・検索・AI から本文が読めるようになります。", () => void doUnmakeSecret(), "外す");
  };

  const doUnmakeSecret = async () => {
    const id = idRef.current;
    const cur = memoCur.current;
    const d = latest.current;
    if (id === null || !cur || !d || !bodyOpenRef.current) return;
    setBusy("暗号化を外しています…");
    try {
      await flush();
      const m = await json<Memo>(await fetch(`/api/memos/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: false, body: latest.current?.body ?? d.body, baseUpdatedAt: memoCur.current?.updatedAt ?? cur.updatedAt }) }));
      await memoSync.adopt(m);
      memoCur.current = m;
      secretRef.current = false;
      setMemo(m);
      toast("E2EE & Lock を外した");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(null);
    }
  };

  const setArchived = async (archived: boolean) => {
    if (idRef.current === null) return;
    await flush();
    await memoSync.run();
    if (idRef.current < 0 || memoSync.status.offline) return void toast("アーカイブは、つながっているときにできる", "error");
    if (archived && !confirm("このメモをアーカイブします。子のメモ・孫のメモもまとめてアーカイブされます。\n戻すときは、戻したメモだけが戻ります（子のメモは、それぞれ戻します）。よいですか？")) return;
    try {
      const m = await json<Memo>(await fetch(`/api/memos/${idRef.current}/${archived ? "archive" : "restore"}`, { method: "POST" }));
      await memoSync.adopt(m);
      setMemo(m);
      setMenu(false);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };

  const setPinned = async (pinned: boolean) => {
    if (idRef.current === null) return;
    await flush();
    await memoSync.run();
    if (idRef.current < 0 || memoSync.status.offline) return void toast("ピン留めは、つながっているときにできる", "error");
    try {
      const m = await json<Memo>(await fetch(`/api/memos/${idRef.current}/${pinned ? "pin" : "unpin"}`, { method: "POST" }));
      await memoSync.adopt(m);
      setMemo(m);
      setMenu(false);
      toast(pinned ? "ピン留めした" : "ピン留めを外した");
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };

  const deleteMemo = async () => {
    if (idRef.current === null) return;
    setMenu(false);
    if (!confirm("このメモを削除します。履歴も消え、元に戻せません。子のメモは残り、このメモの親の下に移ります。よいですか？")) return;
    await flush();
    await memoSync.run();
    if (idRef.current < 0 || memoSync.status.offline) return void toast("削除は、つながっているときにできる", "error");
    try {
      const id = idRef.current;
      const res = await fetch(`/api/memos/${id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      await memoSync.forget(id);
      toast("メモを削除した");
      location.hash = "#/memos";
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };

  const showHistory = async () => {
    setMenu(false);
    if (idRef.current === null) return;
    try {
      setVersions(await json<MemoEvent[]>(await fetch(`/api/memos/${idRef.current}/history`)));
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };

  const back = () => {
    void flush();
    if (window.history.length > 1) window.history.back();
    else location.hash = "#/memos";
  };

  const KIND: Record<MemoEvent["kind"], string> = { create: "作成", edit: "編集", archive: "アーカイブ", restore: "戻した" };
  const who = (a: string) => (a === "app" ? ownerName() : a === CLAUDE_AGENT ? claudeName() : a.startsWith("hermes/") ? a.slice("hermes/".length) : a);
  const crumbs = draft?.project?.trim();
  const ref = id === null ? null : memoRef(id);

  return (
    <div className="flex h-full bg-ground">
      <MemoSidePane current={id} project={draft?.project?.trim() || null} />
      <div className="mx-auto flex h-full w-full max-w-[820px] min-w-0 flex-col">
        {/* 上: 戻る・場所・保存の状態・メニュー */}
        <div className="flex items-center gap-1 px-2 pb-1 pt-[max(env(safe-area-inset-top),10px)]">
          <button onClick={back} aria-label="戻る" className="flex size-11 flex-none items-center justify-center text-ink-2">
            <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] text-mute">
            <a href="#/memos" className="text-mute no-underline hover:text-ink">メモ</a>
            {crumbs && (
              <>
                <span aria-hidden="true">/</span>
                <a href={listHref(new URLSearchParams({ project: crumbs }))} className="truncate text-mute no-underline hover:text-ink">{crumbs}</a>
              </>
            )}
          </div>
          <span className={`flex-none px-1 text-[11.5px] ${save === "error" || save === "conflict" ? "text-orange-ink" : "text-mute"}`} role="status" aria-live="polite">
            {ing(SAVE_LABEL[save])}
          </span>
          <div className="relative flex-none">
            <button onClick={() => setMenu((x) => !x)} disabled={id === null} aria-label="メニュー" aria-expanded={menu} className="flex size-11 items-center justify-center text-ink-2 disabled:opacity-30">
              <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
            </button>
            {menu && (
              <>
                <button className="fixed inset-0 z-10 cursor-default" aria-label="メニューを閉じる" onClick={() => setMenu(false)} />
                <div className="absolute right-1 top-11 z-20 w-56 overflow-hidden rounded-xl border border-line bg-panel py-1 shadow-xl" role="menu">
                  <button role="menuitemcheckbox" aria-checked={highlight} onClick={toggleHighlight} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip">
                    <span className="flex-1">手書きをハイライト</span>
                    {highlight && <span aria-hidden="true" className="font-bold">✓</span>}
                  </button>
                  {!archived && (
                    <button role="menuitem" onClick={() => void setPinned(!memo?.pinnedAt)} className="block w-full px-4 py-2.5 text-left text-[13.5px] hover:bg-chip">
                      {memo?.pinnedAt ? "ピン留めを外す" : "ピン留めする"}
                    </button>
                  )}
                  {/* E2EE とロックは別の操作: E2EE化 → 非E2EE化 → ロックをかける（開いているとき）／ロックを開く（閉じているとき）。外せるのは開いているときだけ */}
                  {!secret && id !== null && id > 0 && !archived && (
                    <button role="menuitem" onClick={() => void makeSecret()} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip"><E2eeIcon size={16} />{t("E2EE化")}</button>
                  )}
                  {secret && !locked && !archived && (
                    <button role="menuitem" onClick={() => void unmakeSecret()} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip"><E2eeIcon size={16} />{t("非E2EE化")}</button>
                  )}
                  {secret && !locked && (
                    <button role="menuitem" onClick={() => (setMenu(false), vault.lock())} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip"><LockIcon size={16} />{t("ロックをかける")}</button>
                  )}
                  {locked && (
                    <button role="menuitem" onClick={() => (setMenu(false), unlocked ? void openBody() : setSheet("open"))} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip"><LockIcon size={16} open />{t("ロックを開く")}</button>
                  )}
                  <button role="menuitem" onClick={showHistory} className="block w-full px-4 py-2.5 text-left text-[13.5px] hover:bg-chip">履歴を見る</button>
                  <button role="menuitem" onClick={() => void setArchived(!archived)} className="block w-full px-4 py-2.5 text-left text-[13.5px] hover:bg-chip">
                    {archived ? "アーカイブから戻す" : "アーカイブする"}
                  </button>
                  <button role="menuitem" onClick={() => void deleteMemo()} className="block w-full px-4 py-2.5 text-left text-[13.5px] text-red-ink hover:bg-chip">削除する</button>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-5 [overflow-wrap:anywhere] md:px-12">
          {error && (
            <div className="mb-3 flex items-center gap-2 rounded-lg bg-orange-soft px-3 py-2 text-xs text-orange-ink" role="alert">
              <span className="min-w-0 flex-1">{error}</span>
              {save === "conflict" && <button onClick={() => location.reload()} className="flex-none font-semibold underline">開き直す</button>}
            </div>
          )}
          {archived && <div className="mb-3 rounded-lg bg-chip px-3 py-2 text-xs text-ink-2">アーカイブ済み。読むだけです（メニューから戻せます）</div>}
          {!draft && !error && <Skeleton />}

          {draft && (
            <>
              <textarea
                value={draft.title}
                onChange={(e) => change({ title: e.target.value.replace(/\n/g, "") })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    viewRef.current?.focus();
                  }
                }}
                readOnly={archived || locked}
                rows={1}
                placeholder="無題"
                aria-label="題"
                ref={(el) => {
                  if (el) {
                    el.style.height = "auto";
                    el.style.height = `${el.scrollHeight}px`;
                  }
                }}
                className="mt-3 block w-full resize-none overflow-hidden bg-transparent text-[22px] font-bold leading-tight tracking-tight text-ink outline-none placeholder:text-line-2"
              />

              {draft.headerImage.trim() && /^https?:\/\//i.test(draft.headerImage.trim()) && (
                <img
                  src={draft.headerImage.trim()}
                  alt=""
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  onError={(e) => (e.currentTarget.style.display = "none")}
                  onLoad={(e) => (e.currentTarget.style.display = "")}
                  className="mt-3 block max-h-64 w-full rounded-xl object-cover"
                />
              )}

              {/* プロパティ */}
              <div className="mt-3 flex flex-col gap-0.5 border-b border-line pb-3 text-[13px]">
                <div className="flex items-center gap-3 rounded-md">
                  <span className="flex w-28 flex-none items-center gap-2 text-mute"><FolderIcon />プロジェクト</span>
                  <ProjectField value={draft.project} options={[...(known?.projects.map((p) => p.name) ?? []), ...allProjects]} onChange={(project) => change({ project })} readOnly={archived} />
                </div>
                <div className="flex items-center gap-3">
                  <span className="flex min-h-8 w-28 flex-none items-center gap-2 text-mute"><Icon name="memo" size={14} />ヘッダー画像</span>
                  <input
                    value={draft.headerImage}
                    onChange={(e) => change({ headerImage: e.target.value })}
                    readOnly={archived || locked}
                    inputMode="url"
                    placeholder="画像のリンク（https://…）"
                    aria-label="ヘッダー画像のリンク"
                    className="min-h-8 min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-mute"
                  />
                </div>
                <div className="flex items-start gap-3">
                  <span className="flex min-h-8 w-28 flex-none items-center gap-2 text-mute"><TagIcon />タグ</span>
                  <TagField tags={draft.tags} onChange={(tags) => !archived && !locked && change({ tags })} suggestions={known?.tags.map((t) => t.name) ?? []} />
                </div>
                <div className="flex items-start gap-3">
                  <span className="flex min-h-8 w-28 flex-none items-center gap-2 text-mute"><AliasIcon />エイリアス</span>
                  <AliasField aliases={draft.aliases} onChange={(aliases) => !archived && !locked && change({ aliases })} readOnly={archived || locked} />
                </div>
              </div>

              {memo && (
                <div className="pt-2 text-[11.5px] text-mute">
                  {secret && <><SecretBadges locked={locked} /> · </>}
                  {ref && <><CopyRef text={ref} className="font-mono" /> · </>}作成 {memoDate(memo.createdAt)} · 更新 {memoDate(memo.updatedAt)}
                </div>
              )}

              {locked && <UnlockPanel onUnlocked={() => void openBody()} />}
              <div className={`pt-4 ${locked ? "hidden" : ""}`}>
                <BodyEditor
                  key={`${initialId}:${archived}:${editorKey}`}
                  initial={draft.body}
                  onChange={(body) => change({ body })}
                  viewRef={viewRef}
                  autoFocus={initialId === "new"}
                  readOnly={archived}
                  makeTask={async (title) => {
                    // このメモのプロジェクト・タグを付けたタスクを作り、本文にも [[番号]] を書く（書くのはエディタ）
                    const d = latest.current;
                    try {
                      const t = await json<{ id: number; ref: string | null }>(
                        await fetch("/api/apptasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, project: d?.project.trim() || null, tags: d?.tags ?? [], body: idRef.current && idRef.current > 0 ? `${memoLinkText(idRef.current)} から` : "" }) }),
                      );
                      return t.ref;
                    } catch (e) {
                      setError(`タスクにできませんでした: ${e instanceof Error ? e.message : String(e)}`);
                      return null;
                    }
                  }}
                />
              </div>

              {/* 親のメモ */}
              {(ref || parentId) && (
                <section className="mt-6 border-t border-line pt-4" aria-label="親のメモ">
                  <div className="flex items-baseline pb-2 text-[12px] font-semibold text-mute">
                    親のメモ
                    {!archived && (parentId ? (
                      <button onClick={() => void changeParent(null)} className="ml-auto font-normal text-ink-2">外す</button>
                    ) : (
                      <button onClick={() => setPickingParent(true)} className="ml-auto font-normal text-ink-2">＋ 親を選ぶ</button>
                    ))}
                  </div>
                  {parentId ? (
                    <a href={`#/memo/${parentId}`} className={`-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13.5px] no-underline hover:bg-chip/60 ${parentArchived ? "text-mute" : "text-ink"}`}>
                      <Icon name="memo" size={14} />
                      <span className="min-w-0 flex-1 truncate">{parentTitle ?? `MEMO-${parentId}`}</span>
                      {parentArchived && <span className="flex-none rounded bg-chip px-1.5 text-[10.5px]">アーカイブ</span>}
                    </a>
                  ) : (
                    <div className="text-[12.5px] text-mute">なし</div>
                  )}
                </section>
              )}

              {/* 子のメモ */}
              {ref && (
                <section className="mt-6 border-t border-line pt-4" aria-label="子のメモ">
                  <div className="flex items-baseline pb-2 text-[12px] font-semibold text-mute">
                    子のメモ
                    <a href={`#/memo/new?${new URLSearchParams({ parent: String(id), ...(draft.project.trim() ? { project: draft.project.trim() } : {}) })}`} className="ml-auto font-normal text-ink-2" aria-label="子のメモを書く" title="子のメモを書く"><Glyph name="plus" size={16} /></a>
                  </div>
                  {children.length === 0 && <div className="text-[12.5px] text-mute">まだありません</div>}
                  {children.map((m) => (
                    <a key={m.id} href={`#/memo/${m.id}`} className={`-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13.5px] no-underline hover:bg-chip/60 ${m.archived ? "text-mute" : "text-ink"}`}>
                      <Icon name="memo" size={14} />
                      <span className="min-w-0 flex-1 truncate">{m.title}</span>
                      {m.archived && <span className="flex-none rounded bg-chip px-1.5 text-[10.5px]">アーカイブ</span>}
                      <span className="flex-none text-[11px] text-mute">{ago(m.updatedAt)}</span>
                    </a>
                  ))}
                </section>
              )}

              {/* このメモに触れているメモ */}
              {ref && (
                <section className="mt-6 border-t border-line pb-24 pt-4" aria-label="関連するメモ">
                  <div className="flex items-baseline pb-2 text-[12px] font-semibold text-mute">
                    このメモに触れているメモ
                    <a href={`#/memo/new?${new URLSearchParams({ link: ref, ...(draft.project.trim() ? { project: draft.project.trim() } : {}) })}`} className="ml-auto font-normal text-ink-2" aria-label="メモを書く" title="メモを書く"><Glyph name="plus" size={16} /></a>
                  </div>
                  {mentions.length === 0 && <div className="text-[12.5px] text-mute">まだありません。別のメモに [[{ref}]] と書くと、ここに出ます</div>}
                  {mentions.map((m) => (
                    <a key={m.id} href={`#/memo/${m.id}`} className="-mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13.5px] text-ink no-underline hover:bg-chip/60">
                      <Icon name="memo" size={14} />
                      <span className="min-w-0 flex-1 truncate">{m.title}</span>
                      <span className="flex-none text-[11px] text-mute">{ago(m.updatedAt)}</span>
                    </a>
                  ))}
                </section>
              )}
            </>
          )}
        </div>

        {/* Markdown の差し込み（押す＝リスト、長押し＝ほかの形）と音声入力。どちらもカーソルの位置に入れる */}
        {draft && !archived && !locked && (
          <div className="pointer-events-none fixed bottom-[max(env(safe-area-inset-bottom),20px)] right-5 z-10">
            <div className="pointer-events-auto flex items-center gap-2">
              <MdInsertButton onPick={(k) => viewRef.current && insertMarkdown(viewRef.current, k)} />
              <div className="rounded-full bg-panel shadow-lg"><MicButton onText={(t) => (viewRef.current ? insertAtCursor(viewRef.current, t) : change({ body: `${draft.body}${t}` }))} size={52} /></div>
            </div>
          </div>
        )}
      </div>

      {busy && <BusyVeil label={busy} />}
      {confirmNode}
      {sheet === "setup" && (
        <SetupSheet
          onClose={() => setSheet(null)}
          onDone={() => {
            setSheet(null);
            void convertToSecret();
          }}
        />
      )}
      {sheet === "unlock" && (
        <Sheet title="メモの鍵を開く" onClose={() => setSheet(null)}>
          {secretWarning}
          <UnlockPanel
            onUnlocked={() => {
              setSheet(null);
              void convertToSecret();
            }}
          />
        </Sheet>
      )}

      {sheet === "open" && (
        <Sheet title="メモの鍵を開く" onClose={() => setSheet(null)}>
          <UnlockPanel
            onUnlocked={() => {
              setSheet(null);
              void openBody();
            }}
          />
        </Sheet>
      )}

      {pickingParent && <ParentPicker self={id} onPick={(p) => void changeParent(p)} onClose={() => setPickingParent(false)} />}

      {/* 履歴（下からのシート） */}
      {versions && (
        <div className="fixed inset-0 z-30 flex flex-col justify-end bg-black/40" onClick={() => setVersions(null)}>
          <div className={`mx-auto w-full max-w-[720px] max-h-[75vh] overflow-y-auto rounded-t-2xl bg-panel px-4 pb-[max(env(safe-area-inset-bottom),20px)] pt-3`} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="履歴">
            <div className="mx-auto mb-3 h-1 w-10 rounded-pill bg-line-2" />
            <div className="flex items-center pb-2">
              <div className="flex-1 text-[15px] font-bold">履歴</div>
              <button onClick={() => setVersions(null)} aria-label="閉じる" className="flex size-10 items-center justify-center"><Icon name="close" size={18} /></button>
            </div>
            <ol className="m-0 flex list-none flex-col p-0">
              {versions.map((e) => (
                <li key={e.id} className="border-t border-line py-2.5">
                  <details>
                    <summary className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-2">
                      <span className="font-semibold text-ink">{KIND[e.kind]}</span>
                      <span>{who(e.author)}</span>
                      <span className="ml-auto text-[11.5px] tabular-nums text-mute">{new Date(e.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                    </summary>
                    <div className="pt-2 text-[11.5px] text-mute">{[e.project, ...e.tags.map((t) => `#${t}`)].filter(Boolean).join(" ")}</div>
                    <div className="pt-1 text-sm font-bold">{e.title}</div>
                    <pre className="m-0 whitespace-pre-wrap pt-1 font-sans text-xs leading-relaxed text-ink-2">{secret ? "（E2EE & Lock のメモの本文は、履歴に残しません）" : e.body}</pre>
                  </details>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}
