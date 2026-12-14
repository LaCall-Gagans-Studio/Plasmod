// メモとタスクで共通の入力部品
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useId, useRef, useState } from "react";
import { memoExtensions, type MdKind } from "./live-preview";
import { Glyph } from "./sheet";
import { tagRows } from "./tag-tree";
import { normalizeAliases, splitAliasInput } from "../shared/aliases";
import { useLongPress } from "./touch";

export { json, FolderIcon, TagIcon } from "./memo-light";

/**
 * プロジェクトの選択（メモ・タスク共通）。入力の途中では何も作らない:
 * 検索ボックスで絞って選ぶか、「新しく追加」を選んだときだけ新しい名前が決まる
 */
export function ProjectField({ value, options, onChange, readOnly }: { value: string; options: string[]; onChange: (v: string) => void; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const term = q.trim();
  const names = [...new Set([...options, ...(value ? [value] : [])])];
  const hits = names.filter((n) => n.toLowerCase().includes(term.toLowerCase()));
  // 並び: 未仕訳（外す）→ 一致したプロジェクト → 新しく追加（検索語があって、同じ名前がまだ無いとき）
  const items: { key: string; label: string; v: string; add?: boolean }[] = [
    ...(term ? [] : [{ key: "none", label: "未仕訳", v: "" }]),
    ...hits.map((n) => ({ key: `p:${n}`, label: n, v: n })),
    ...(term && !names.some((n) => n === term) ? [{ key: "add", label: `＋ 「${term}」を新しく追加`, v: term, add: true }] : []),
  ];
  const close = () => {
    setOpen(false);
    setQ("");
    setHi(0);
  };
  const pick = (v: string) => {
    if (v !== value) onChange(v);
    close();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && close();
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <div ref={box} className="relative min-w-0 flex-1">
      <button
        type="button"
        disabled={readOnly}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`プロジェクト: ${value || "未仕訳"}`}
        className={`flex min-h-8 w-full min-w-0 items-center gap-1 bg-transparent text-left outline-none disabled:cursor-default ${value ? "text-ink" : "text-mute"}`}
      >
        <span className="truncate">{value || "未仕訳"}</span>
        {!readOnly && <span className="ml-auto flex-none text-[10px] text-mute" aria-hidden="true">▾</span>}
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-full min-w-56 max-w-80 rounded-xl border border-line-2 bg-panel p-1.5 shadow-lg">
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setHi(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(h + 1, items.length - 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
              else if (e.key === "Enter") {
                e.preventDefault();
                const it = items[hi];
                if (it) pick(it.v);
              } else if (e.key === "Escape") close();
            }}
            placeholder="プロジェクトを検索"
            aria-label="プロジェクトを検索"
            aria-controls={id}
            className="mb-1 min-h-9 w-full rounded-lg border border-line-2 bg-panel-2 px-2.5 text-[13.5px] text-ink outline-none focus:border-ink"
          />
          <div id={id} role="listbox" className="flex max-h-60 flex-col overflow-y-auto">
            {items.map((it, i) => (
              <button
                key={it.key}
                type="button"
                role="option"
                aria-selected={!it.add && it.v === value}
                onMouseEnter={() => setHi(i)}
                onClick={() => pick(it.v)}
                className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13.5px] ${i === hi ? "bg-chip" : ""} ${it.add ? "font-semibold text-blue" : it.v ? "text-ink" : "text-mute"}`}
              >
                <span className="truncate">{it.label}</span>
                {!it.add && it.v === value && <span className="ml-auto flex-none text-[12px]" aria-hidden="true">✓</span>}
              </button>
            ))}
            {items.length === 0 && <div className="px-2 py-2 text-[12.5px] text-mute">当てはまるプロジェクトはありません</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * タグの入力。「email/tohma@example.com」のように「/」で区切るとネストしたタグになる。
 * サジェストは先頭の階層だけを出し、ネストしたものは束（email ▸）に畳む。束を押すと中身が開く。
 * 文字を入れたときは、束を使わず一致したタグを全部（email/ の下も）出す
 */
export function TagField({ tags, onChange, suggestions }: { tags: string[]; onChange: (t: string[]) => void; suggestions: string[] }) {
  const [text, setText] = useState("");
  const [focus, setFocus] = useState(false);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  const box = useRef<HTMLDivElement>(null);
  const listId = useId();
  const add = (raw: string) => {
    const vs = raw.split(/[,、\s]+/).map((v) => v.replace(/^#+/, "").trim()).filter(Boolean);
    const next = [...tags];
    for (const v of vs) if (!next.includes(v)) next.push(v);
    if (next.length !== tags.length) onChange(next);
    setText("");
  };
  const rows = tagRows(suggestions, tags, text, openGroups);
  const toggle = (path: string) =>
    setOpenGroups((s) => {
      const n = new Set(s);
      if (!n.delete(path)) n.add(path);
      return n;
    });
  useEffect(() => {
    if (!focus) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setFocus(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [focus]);
  return (
    <div ref={box} className="relative flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1">
      {tags.map((t) => (
        <span key={t} className="flex items-center rounded-pill bg-blue-soft py-0.5 pl-2 pr-0.5 text-[12.5px] text-blue">
          #{t}
          <button onClick={() => onChange(tags.filter((x) => x !== t))} aria-label={`タグ ${t} を外す`} className="flex size-5 items-center justify-center rounded-full opacity-60 hover:opacity-100">
            ×
          </button>
        </span>
      ))}
      <input
        value={text}
        onFocus={() => setFocus(true)}
        onChange={(e) => (/[,、\s]$/.test(e.target.value) ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            add(text);
          } else if (e.key === "Escape") setFocus(false);
          else if (e.key === "Backspace" && !text && tags.length) onChange(tags.slice(0, -1));
        }}
        onBlur={() => text.trim() && add(text)}
        placeholder={tags.length ? "" : "未仕訳"}
        aria-label="タグ"
        aria-controls={listId}
        aria-expanded={focus && rows.length > 0}
        className="min-w-20 flex-1 bg-transparent py-1 text-[13.5px] text-ink outline-none placeholder:text-mute"
      />
      {focus && rows.length > 0 && (
        // 押しても入力欄のフォーカスを外さない（外すと blur で入力途中の文字がタグになる）
        <div id={listId} role="listbox" aria-label="タグの候補" onMouseDown={(e) => e.preventDefault()} className="absolute left-0 top-full z-30 mt-1 flex max-h-60 w-full min-w-56 max-w-80 flex-col overflow-y-auto rounded-xl border border-line-2 bg-panel p-1.5 shadow-lg">
          {rows.map((r) =>
            r.kind === "group" ? (
              <button
                key={`g:${r.path}`}
                type="button"
                role="option"
                aria-selected={false}
                aria-expanded={r.open}
                onClick={() => toggle(r.path)}
                style={{ paddingLeft: 8 + r.depth * 16 }}
                className="flex min-h-9 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[13.5px] text-ink hover:bg-chip"
              >
                <span className="w-3 flex-none text-[10px] text-mute" aria-hidden="true">{r.open ? "▾" : "▸"}</span>
                <span className="min-w-0 truncate font-semibold">{r.label}</span>
                <span className="ml-auto flex-none rounded-pill bg-chip px-1.5 text-[10.5px] tabular-nums text-mute">{r.count}</span>
              </button>
            ) : (
              <button
                key={`t:${r.tag}`}
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => (onChange([...tags, r.tag]), setText(""))}
                style={{ paddingLeft: 8 + r.depth * 16 }}
                className="flex min-h-9 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[13.5px] text-ink hover:bg-chip"
              >
                <span className="flex-none text-mute" aria-hidden="true">#</span>
                <span className="min-w-0 truncate">{r.label}</span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/**
 * エイリアス（別名）の入力。タグと同じく Enter・改行で1つずつ区切って丸に並べる。
 * タグと違い、空白は名前の一部として残し、候補は出さない（検索で引くための呼び名なので）
 */
export function AliasField({ aliases, onChange, readOnly }: { aliases: string[]; onChange: (a: string[]) => void; readOnly?: boolean }) {
  const [text, setText] = useState("");
  const add = (raw: string) => {
    const next = normalizeAliases([...aliases, ...splitAliasInput(raw)]);
    if (next.join("\n") !== aliases.join("\n")) onChange(next);
    setText("");
  };
  return (
    <div className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1">
      {aliases.map((a) => (
        <span key={a} className="flex max-w-full items-center rounded-pill bg-chip py-0.5 pl-2 pr-0.5 text-[12.5px] text-ink">
          <span className="min-w-0 truncate">{a}</span>
          {!readOnly && (
            <button onClick={() => onChange(aliases.filter((x) => x !== a))} aria-label={`エイリアス ${a} を外す`} className="flex size-5 flex-none items-center justify-center rounded-full opacity-60 hover:opacity-100">
              ×
            </button>
          )}
        </span>
      ))}
      {!readOnly && (
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            // 改行を含む貼り付けは、行ごとに1つずつ
            const t = e.clipboardData.getData("text");
            if (!/\r?\n/.test(t)) return;
            e.preventDefault();
            add(`${text}${t}`);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add(text);
            } else if (e.key === "Backspace" && !text && aliases.length) onChange(aliases.slice(0, -1));
          }}
          onBlur={() => text.trim() && add(text)}
          placeholder={aliases.length ? "" : "別の呼び名（Enter で区切る）"}
          aria-label="エイリアス"
          autoComplete="off"
          className="min-w-20 flex-1 bg-transparent py-1 text-[13.5px] text-ink outline-none placeholder:text-mute"
        />
      )}
    </div>
  );
}

/** Markdown の本文のエディタ（ライブプレビュー） */
export function BodyEditor({
  initial,
  onChange,
  viewRef,
  autoFocus,
  readOnly,
  minClass = "min-h-[50vh]",
  hint = "書きはじめる…",
  makeTask = null,
}: {
  initial: string;
  onChange: (t: string) => void;
  viewRef: React.MutableRefObject<EditorView | null>;
  autoFocus: boolean;
  readOnly: boolean;
  minClass?: string;
  hint?: string;
  /** チェックの行（- [ ] …）をタスクにする。作ったタスクの番号を返す */
  makeTask?: ((title: string) => Promise<string | null>) | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const makeRef = useRef(makeTask);
  makeRef.current = makeTask;
  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: initial, extensions: [memoExtensions((t) => changeRef.current(t), hint, makeTask ? (title) => makeRef.current?.(title) ?? Promise.resolve(null) : null), EditorView.editable.of(!readOnly)] }),
    });
    viewRef.current = view;
    if (autoFocus) view.focus();
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 開いたときの中身だけで作る（以後はエディタが持つ）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={host} className={minClass} />;
}

/** 長押しのメニューに並べる形（上から） */
const MD_KINDS: { kind: MdKind; mark: string; label: string }[] = [
  { kind: "list", mark: "•", label: "リスト" },
  { kind: "ol", mark: "1.", label: "番号リスト" },
  { kind: "check", mark: "☐", label: "チェックボックス" },
  { kind: "heading", mark: "H", label: "見出し" },
  { kind: "quote", mark: "❝", label: "引用" },
  { kind: "code", mark: "</>", label: "コードブロック" },
  { kind: "html", mark: "<>", label: "HTML の箱" },
  { kind: "json", mark: "{}", label: "JSON の箱" },
  { kind: "hr", mark: "—", label: "区切り線" },
  { kind: "table", mark: "▦", label: "表" },
];

/** メモ・タスクの本文の右下のボタン。押すとリスト、長押しで形を選ぶメニュー */
export function MdInsertButton({ onPick, onOpenChange }: { onPick: (k: MdKind) => void; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpenState] = useState(false);
  const setOpen = (v: boolean) => {
    setOpenState(v);
    onOpenChange?.(v);
  };
  const press = useLongPress(() => setOpen(true));
  // ボタンを押しても本文のカーソル（キーボード）を外さない
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div className="relative">
      {open && (
        <>
          <div className="fixed inset-0" onClick={() => setOpen(false)} aria-hidden="true" />
          <div role="menu" aria-label="Markdown を入れる" className="absolute bottom-[60px] right-0 flex w-[190px] flex-col overflow-hidden rounded-2xl bg-panel py-1 shadow-[0_12px_40px_rgba(0,0,0,0.18)]">
            {MD_KINDS.map((m) => (
              <button
                key={m.kind}
                role="menuitem"
                onMouseDown={keepFocus}
                onClick={() => {
                  setOpen(false);
                  onPick(m.kind);
                }}
                className="flex min-h-11 items-center gap-3 px-3.5 text-left text-[14px] text-ink active:bg-chip/70"
              >
                <span className="w-6 flex-none text-center font-mono text-[13px] font-semibold text-ink-2">{m.mark}</span>
                {m.label}
              </button>
            ))}
          </div>
        </>
      )}
      <button
        {...press}
        onMouseDown={keepFocus}
        onClick={() => onPick("list")}
        aria-label="リストを入れる（長押しでほかの形）"
        title="リストを入れる（長押し・右クリックでほかの形）"
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex size-[52px] select-none items-center justify-center rounded-full bg-panel text-ink-2 shadow-lg [-webkit-touch-callout:none]"
      >
        <Glyph name="list" size={22} />
      </button>
    </div>
  );
}
