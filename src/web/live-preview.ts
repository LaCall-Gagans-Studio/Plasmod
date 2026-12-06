// メモのエディタ（CodeMirror 6）。Obsidian のライブプレビューのように、カーソルがある行だけ Markdown の記号を見せ、
// ほかの行は見出し・太字・斜体・取り消し線・コード・リンク・箇条書き・チェック・引用・区切り線・表を整形して出す。
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type Extension, Facet, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, placeholder, WidgetType } from "@codemirror/view";
import { memoIdOf } from "../shared/memo-ref";
import { lookupIssue } from "./badges";
import { type Attribution, humanRanges, nextVersion } from "./memo-authorship";
import { parseBlocks } from "./markdown";
import { writeClipboard } from "./touch";
import { jsonBoxTheme, renderJsonBox } from "./json-box";

/** チェックの行（- [ ] …）をタスクにする関数（メモの画面が渡す）。作ったタスクの番号を返す */
const makeTaskFacet = Facet.define<((title: string) => Promise<string | null>) | null, ((title: string) => Promise<string | null>) | null>({
  combine: (v) => v.find((x) => !!x) ?? null,
});

const TASK_REF = /\[\[([A-Z][A-Z0-9]{1,9}-\d{1,6})\]\]/g;
const STATE_CLS: Record<string, string> = { completed: "is-done", canceled: "is-done", started: "is-doing" };

/** [[TASK-123]]・[[MEMO-9]]: 番号・題・状態のチップ。押すとタスク・メモを開く */
class TaskRefWidget extends WidgetType {
  constructor(
    readonly ref: string,
    /** チェックの行など、題がもう書いてあるところでは番号と状態だけ */
    readonly compact = false,
  ) {
    super();
  }
  eq(o: TaskRefWidget) {
    return o.ref === this.ref && o.compact === this.compact;
  }
  toDOM() {
    const a = document.createElement("a");
    a.className = "cm-lp-taskref";
    a.textContent = this.ref;
    void lookupIssue(this.ref).then((i) => {
      if (!i) return a.classList.add("is-missing");
      a.href = i.url;
      a.title = `${i.title}（${i.state}）`;
      a.textContent = "";
      const id = document.createElement("span");
      id.className = "cm-lp-taskref-id";
      id.textContent = this.ref;
      a.append(id);
      if (!this.compact) {
        const t = document.createElement("span");
        t.textContent = ` ${i.title}`;
        a.append(t);
      }
      const cls = STATE_CLS[i.stateType];
      if (cls) a.classList.add(cls);
    });
    a.addEventListener("mousedown", (e) => {
      if (a.href) {
        e.preventDefault();
        location.hash = new URL(a.href).hash;
      }
    });
    return a;
  }
  ignoreEvent() {
    return true;
  }
}

/** チェックの行の右端の「タスクにする」 */
class TaskifyWidget extends WidgetType {
  constructor(
    readonly lineFrom: number,
    readonly title: string,
  ) {
    super();
  }
  eq(o: TaskifyWidget) {
    return o.lineFrom === this.lineFrom && o.title === this.title;
  }
  toDOM(view: EditorView) {
    const b = document.createElement("button");
    b.className = "cm-lp-taskify";
    b.textContent = "→ タスクにする";
    b.setAttribute("aria-label", `「${this.title}」をタスクにする`);
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const make = view.state.facet(makeTaskFacet);
      if (!make || b.disabled) return;
      b.disabled = true;
      b.textContent = "作っています…";
      void make(this.title).then((ref) => {
        if (!ref) {
          b.disabled = false;
          b.textContent = "→ タスクにする";
          return;
        }
        const line = view.state.doc.lineAt(Math.min(this.lineFrom, view.state.doc.length));
        view.dispatch({ changes: { from: line.to, insert: ` [[${ref}]]` } });
      });
    });
    return b;
  }
  ignoreEvent() {
    return true;
  }
}

/** エディタにフォーカスがあるか。無いときは全部の行を整形して見せる */
const setFocus = StateEffect.define<boolean>();
const focused = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => tr.effects.reduce((x, e) => (e.is(setFocus) ? e.value : x), v),
});
const focusTracker = EditorView.focusChangeEffect.of((_state, f) => setFocus.of(f));

/** 選択（カーソル）が触れている行の番号 */
function activeLines(state: EditorState): Set<number> {
  const out = new Set<number>();
  if (!state.field(focused, false)) return out;
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) out.add(n);
  }
  return out;
}

class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(o: BulletWidget) {
    return o.depth === this.depth;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-bullet";
    s.textContent = this.depth % 2 ? "◦" : "•";
    return s;
  }
}

class CheckWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super();
  }
  eq(o: CheckWidget) {
    return o.checked === this.checked && o.pos === this.pos;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = `cm-lp-check${this.checked ? " is-checked" : ""}`;
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    box.textContent = this.checked ? "✓" : "";
    // 押してもカーソルを動かさず（記号を出さず）に、[ ] と [x] を切り替える
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? " " : "x" } });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

class RuleWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const hr = document.createElement("span");
    hr.className = "cm-lp-hr";
    return hr;
  }
}

class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly from: number,
  ) {
    super();
  }
  eq(o: TableWidget) {
    return o.source === this.source && o.from === this.from;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-lp-table";
    const b = parseBlocks(this.source).find((x) => x.type === "table");
    if (b && b.type === "table") {
      const t = document.createElement("table");
      const tr = t.createTHead().insertRow();
      for (const h of b.head) {
        const th = document.createElement("th");
        th.textContent = h.replace(/\*\*|`/g, "");
        tr.appendChild(th);
      }
      const body = t.createTBody();
      for (const r of b.rows) {
        const row = body.insertRow();
        for (const c of r) row.insertCell().textContent = c.replace(/\*\*|`/g, "");
      }
      wrap.appendChild(t);
    } else wrap.textContent = this.source;
    // 押すと表の先頭にカーソルを置く（表は Markdown のまま編集できる）
    wrap.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: EditorSelection.cursor(this.from) });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** ![名前](https://…): 写真を本文の中に出す。押すと Markdown に戻して編集できる */
class ImageWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(o: ImageWidget) {
    return o.url === this.url && o.alt === this.alt;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "cm-lp-img";
    const img = document.createElement("img");
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.alt = this.alt;
    img.src = this.url;
    img.addEventListener("error", () => {
      wrap.className = "cm-lp-img-missing";
      wrap.textContent = `写真を読み込めません${this.alt ? `: ${this.alt}` : ""}`;
    });
    // 読み込みで高さが変わるので、エディタに測り直してもらう
    img.addEventListener("load", () => view.requestMeasure());
    wrap.append(img);
    wrap.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: EditorSelection.cursor(view.posAtDOM(wrap)) });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** 長い読み物も枠の中でスクロールさせない */
const BOX_MAX_HEIGHT = 30000;
/** 枠のページから「ready」が来るまで待つ時間。過ぎたらスクリプトなしの表示にする */
const BOX_READY_MS = 3000;
/** 箱から開けるのは別のメモだけ */
export const isMemoHash = (h: unknown): h is string => typeof h === "string" && /^#\/memo\/\d+$/.test(h);
export const isExternalHref = (h: unknown): h is string => {
  if (typeof h !== "string") return false;
  try {
    return new URL(h).protocol === "https:";
  } catch {
    return false;
  }
};

/** 枠の中で押された外部リンクを、アプリ本体の普通のリンクと同じ道で開く。枠のスクリプトが勝手に開けないよう、押した直後だけ通す */
function openBoxLink(href: string) {
  if (!navigator.userActivation?.isActive) return;
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.click();
}

/** コードブロックの右上の「コピー」。囲みの中身（``` の行は除く）をクリップボードへ */
class CopyCodeWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: CopyCodeWidget) {
    return o.text === this.text;
  }
  toDOM() {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cm-lp-copy";
    b.textContent = "コピー";
    b.setAttribute("aria-label", "コードをコピー");
    // エディタにフォーカス・カーソル移動を奪わせない
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      e.preventDefault();
      void writeClipboard(this.text).then((ok) => {
        b.textContent = ok ? "コピーした" : "できなかった";
        setTimeout(() => (b.textContent = "コピー"), 1500);
      });
    });
    return b;
  }
  ignoreEvent() {
    return true;
  }
}

/** 枠のページ（/memo-box）に届かないとき（オフライン）の表示用。sandbox の枠はオフラインの写し（Service Worker）を使えないので、アプリ自身が持つ HTML で出す。スクリプトは動かさない */
export function boxFallbackDoc(source: string, dark: boolean): string {
  const c = dark ? "dark" : "light";
  return `<!doctype html><html data-theme=${c}><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><style>:root{color-scheme:${c}}html,body{margin:0}body{padding:2px 0;font:15px/1.7 system-ui,'Noto Sans JP',sans-serif;background:transparent;color:${dark ? "#f2f1ec" : "#17171a"};overflow-wrap:anywhere}img,svg{max-width:100%}</style>${source}`;
}

/** ```html の箱: 隔離した枠の中で表示する。スクリプトは動くが、アプリの中身・API には届かない。枠のページに届かなければ、スクリプトなしで表示する */
class HtmlBoxWidget extends WidgetType {
  private off: (() => void) | null = null;
  constructor(readonly source: string) {
    super();
  }
  eq(o: HtmlBoxWidget) {
    return o.source === this.source;
  }
  get estimatedHeight() {
    return 240;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-lp-box";
    const frame = document.createElement("iframe");
    // 外部リンクは親が開く（openBoxLink）。allow-popups はリンク先が別窓を開くとき用に残す。allow-same-origin は付けない（アプリの中身に触れさせない）
    frame.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.title = "HTML の表示";
    frame.src = "/memo-box";
    frame.style.height = "200px";
    const dark = document.documentElement.dataset.theme === "dark" || (document.documentElement.dataset.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    let ready = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 枠のページに届かない（オフライン）: スクリプトなしの枠に差し替える。同じ出どころの枠だが、スクリプトは sandbox と CSP の両方で動かない
    const fallback = () => {
      if (ready || !frame.isConnected) return;
      const f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-same-origin");
      f.setAttribute("referrerpolicy", "no-referrer");
      f.title = "HTML の表示（オフライン）";
      f.style.height = frame.style.height;
      f.srcdoc = boxFallbackDoc(this.source, dark);
      f.addEventListener("load", () => {
        const doc = f.contentDocument;
        if (!doc) return;
        const fit = () => {
          f.style.height = `${Math.min(BOX_MAX_HEIGHT, Math.max(48, Math.ceil(doc.documentElement.scrollHeight)))}px`;
          view.requestMeasure();
        };
        new ResizeObserver(fit).observe(doc.documentElement);
        doc.addEventListener("click", (e) => {
          const a = (e.target as Element | null)?.closest?.("a[href]");
          if (!a) return;
          const raw = a.getAttribute("href") ?? "";
          const h: unknown = raw;
          if (isMemoHash(h)) {
            e.preventDefault();
            location.hash = h;
          } else if (isExternalHref(h)) {
            e.preventDefault();
            openBoxLink(h);
          } else if (!raw.startsWith("#")) e.preventDefault();
        });
        fit();
      });
      frame.replaceWith(f);
    };
    timer = setTimeout(fallback, navigator.onLine === false ? 50 : BOX_READY_MS);
    const on = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const d = e.data as { plasmodBox?: string; h?: unknown; hash?: unknown; href?: unknown };
      if (d?.plasmodBox === "ready") {
        ready = true;
        clearTimeout(timer);
        frame.contentWindow?.postMessage({ html: this.source, dark }, "*");
      } else if (d?.plasmodBox === "height" && typeof d.h === "number") {
        frame.style.height = `${Math.min(BOX_MAX_HEIGHT, Math.max(48, Math.ceil(d.h)))}px`;
        view.requestMeasure();
      } else if (d?.plasmodBox === "open" && isMemoHash(d.hash)) location.hash = d.hash;
      else if (d?.plasmodBox === "external" && isExternalHref(d.href)) openBoxLink(d.href);
    };
    addEventListener("message", on);
    this.off = () => {
      clearTimeout(timer);
      removeEventListener("message", on);
    };
    const edit = document.createElement("button");
    edit.className = "cm-lp-box-edit";
    edit.textContent = "HTML を編集";
    edit.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: EditorSelection.cursor(view.posAtDOM(wrap)) });
      view.focus();
    });
    wrap.append(frame, edit);
    return wrap;
  }
  destroy() {
    this.off?.();
  }
  ignoreEvent() {
    return true;
  }
}

/** ```json の箱: JSON を読んで、折りたためる木で表示する（色分け・各部分のコピー）。読めなければ理由を出す。カーソルが入ると元の文字に戻る */
class JsonBoxWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }
  eq(o: JsonBoxWidget) {
    return o.source === this.source;
  }
  get estimatedHeight() {
    return 160;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-lp-jbox";
    wrap.contentEditable = "false";
    // 箱の中を触っても（文字・余白・枠の上でも）カーソルを入れず、元の文字を開かない。開くのは「JSON を編集」だけ。HTML の箱と同じ
    wrap.addEventListener("mousedown", (e) => e.preventDefault());
    const box = renderJsonBox(this.source, (text, done) => void writeClipboard(text).then(done));
    // 木の大きさが変わる（開閉）たびに、エディタに高さを測り直させる
    new ResizeObserver(() => view.requestMeasure()).observe(box);
    const edit = document.createElement("button");
    edit.className = "cm-lp-jbox-edit";
    edit.textContent = "JSON を編集";
    edit.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: EditorSelection.cursor(view.posAtDOM(wrap)) });
      view.focus();
    });
    wrap.append(box, edit);
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

const hide = Decoration.replace({});
const line = (cls: string) => Decoration.line({ class: cls });
const mark = (cls: string) => Decoration.mark({ class: cls });

function build(state: EditorState): DecorationSet {
  const tree = ensureSyntaxTree(state, state.doc.length, 300);
  if (!tree) return Decoration.none;
  const active = activeLines(state);
  const doc = state.doc;
  const lineOf = (pos: number) => doc.lineAt(pos).number;
  const isActive = (from: number, to: number) => {
    for (let n = lineOf(from); n <= lineOf(Math.max(from, to - 1)); n++) if (active.has(n)) return true;
    return false;
  };
  const deco: Range<Decoration>[] = [];
  const sel = state.selection.ranges;
  const touched = (from: number, to: number) => !!state.field(focused, false) && sel.some((r) => r.to >= from && r.from <= to);

  tree.iterate({
    enter: (n) => {
      const { from, to } = n;
      const name = n.name;
      const h = /^ATXHeading(\d)$/.exec(name);
      if (h) {
        deco.push(line(`cm-lp-h cm-lp-h${h[1]}`).range(doc.lineAt(from).from));
        return;
      }
      switch (name) {
        case "HeaderMark": {
          // 「## 」の記号と後ろの空白
          const end = Math.min(doc.lineAt(from).to, to + 1);
          if (!isActive(from, to) && n.node.parent?.name.startsWith("ATXHeading")) deco.push(hide.range(from, end));
          return;
        }
        case "StrongEmphasis":
          deco.push(mark("cm-lp-strong").range(from, to));
          return;
        case "Emphasis":
          deco.push(mark("cm-lp-em").range(from, to));
          return;
        case "Strikethrough":
          deco.push(mark("cm-lp-strike").range(from, to));
          return;
        case "InlineCode":
          deco.push(mark("cm-lp-code").range(from, to));
          return;
        case "EmphasisMark":
        case "StrikethroughMark":
          if (!isActive(from, to)) deco.push(hide.range(from, to));
          return;
        case "CodeMark":
          if (n.node.parent?.name === "InlineCode" && !isActive(from, to)) deco.push(hide.range(from, to));
          return;
        case "Link": {
          // [文字](URL): カーソルの無い行では文字だけを出す
          if (isActive(from, to)) {
            deco.push(mark("cm-lp-link-raw").range(from, to));
            return false;
          }
          const marks = n.node.getChildren("LinkMark");
          if (marks.length >= 2) {
            deco.push(hide.range(marks[0].from, marks[0].to));
            deco.push(mark("cm-lp-link").range(marks[0].to, marks[1].from));
            deco.push(hide.range(marks[1].from, to));
          }
          return false;
        }
        case "Image": {
          // カーソルの無い行では写真に。https の URL だけ（http は画面の守りで止まる）
          const url = n.node.getChild("URL");
          const src = url ? doc.sliceString(url.from, url.to) : "";
          if (isActive(from, to) || !/^https:\/\//i.test(src)) {
            deco.push(mark("cm-lp-link-raw").range(from, to));
            return false;
          }
          const marks = n.node.getChildren("LinkMark");
          const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : "";
          deco.push(Decoration.replace({ widget: new ImageWidget(src, alt) }).range(from, to));
          return false;
        }
        case "URL":
          if (n.node.parent?.name !== "Link" && n.node.parent?.name !== "Image") deco.push(mark("cm-lp-link").range(from, to));
          return;
        case "Blockquote":
          for (let p = from; p <= to; ) {
            const l = doc.lineAt(p);
            deco.push(line("cm-lp-quote").range(l.from));
            p = l.to + 1;
          }
          return;
        case "QuoteMark": {
          const end = Math.min(doc.lineAt(from).to, to + 1);
          if (!isActive(from, to)) deco.push(hide.range(from, end));
          return;
        }
        case "ListItem": {
          const lm = n.node.getChild("ListMark");
          if (!lm) return;
          const l = doc.lineAt(lm.from);
          const depth = Math.floor((lm.from - l.from) / 2);
          const task = n.node.getChild("Paragraph")?.getChild("Task") ?? n.node.getChild("Task");
          const tm = task?.getChild("TaskMarker");
          if (tm && lineOf(tm.from) === l.number) {
            const checked = /x/i.test(doc.sliceString(tm.from, tm.to));
            // チェックは、カーソルがあっても箱で出す（記号は箱の前の「- 」だけ隠す）
            deco.push(Decoration.replace({ widget: new CheckWidget(checked, tm.from) }).range(lm.from, tm.to));
            if (checked) deco.push(mark("cm-lp-done").range(tm.to, l.to));
            return;
          }
          const text = doc.sliceString(lm.from, lm.to);
          // 箇条書きの点は、カーソルが記号のすぐそばにあるときだけ「-」に戻す（行のほかの場所では点のまま）
          const nearMark = !!state.field(focused, false) && sel.some((r) => r.from <= lm.to + 1 && r.to >= lm.from);
          if (/^[-*+]$/.test(text) && !nearMark) deco.push(Decoration.replace({ widget: new BulletWidget(depth) }).range(lm.from, lm.to));
          else deco.push(mark("cm-lp-listmark").range(lm.from, lm.to));
          return;
        }
        case "HorizontalRule":
          if (!isActive(from, to)) deco.push(Decoration.replace({ widget: new RuleWidget() }).range(from, to));
          return;
        case "FencedCode": {
          const info = n.node.getChild("CodeInfo");
          const lang = info ? doc.sliceString(info.from, info.to).trim().toLowerCase() : "";
          if (lang === "html" || lang === "json") {
            const a = doc.lineAt(from);
            const b = doc.lineAt(to);
            if (!touched(a.from, b.to)) {
              const closed = b.number > a.number && /^\s*(`{3,}|~{3,})\s*$/.test(b.text);
              const inner = doc.sliceString(Math.min(a.to + 1, doc.length), closed ? b.from : b.to);
              deco.push(Decoration.replace({ widget: lang === "json" ? new JsonBoxWidget(inner) : new HtmlBoxWidget(inner), block: true }).range(a.from, b.to));
              return false;
            }
          }
          const first = doc.lineAt(from).number;
          const last = doc.lineAt(to).number;
          const inside = isActive(from, to);
          for (let k = first; k <= last; k++) {
            const l = doc.line(k);
            const fence = k === first || k === last;
            deco.push(line(`cm-lp-codeblock${fence ? " cm-lp-fence" : ""}${fence && !inside ? " cm-lp-fence-quiet" : ""}`).range(l.from));
          }
          {
            const a = doc.line(first);
            const b = doc.line(last);
            const closed = last > first && /^\s*(`{3,}|~{3,})\s*$/.test(b.text);
            const code = doc.sliceString(Math.min(a.to + 1, doc.length), closed ? Math.max(a.to + 1, b.from - 1) : b.to);
            if (code) deco.push(Decoration.widget({ widget: new CopyCodeWidget(code), side: 1 }).range(a.to));
          }
          return false;
        }
        case "Table": {
          const a = doc.lineAt(from);
          const b = doc.lineAt(to);
          if (touched(a.from, b.to)) {
            for (let k = a.number; k <= b.number; k++) deco.push(line("cm-lp-table-raw").range(doc.line(k).from));
          } else deco.push(Decoration.replace({ widget: new TableWidget(doc.sliceString(a.from, b.to), a.from), block: true }).range(a.from, b.to));
          return false;
        }
      }
    },
  });
  // [[TASK-123]]・[[MEMO-9]]: カーソルの無い行ではチップにする
  const make = state.facet(makeTaskFacet);
  for (let n = 1; n <= doc.lines; n++) {
    const l = doc.line(n);
    if (!l.text.includes("[[") && !(make && /^\s*[-*+]\s+\[ \]\s+\S/.test(l.text))) continue;
    const isActive = active.has(n);
    let hasRef = false;
    for (const m of l.text.matchAll(TASK_REF)) {
      // メモへのつながりは、その行がタスクになっている印ではない。チェックの行でもメモの題は見せる
      const isMemo = memoIdOf(m[1]) !== null;
      if (!isMemo) hasRef = true;
      const from = l.from + (m.index ?? 0);
      if (!isActive) deco.push(Decoration.replace({ widget: new TaskRefWidget(m[1], !isMemo && /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l.text)) }).range(from, from + m[0].length));
      else deco.push(mark("cm-lp-taskref-raw").range(from, from + m[0].length));
    }
    // まだタスクにしていないチェックの行: カーソルがあるとき、右端に「タスクにする」
    const box = /^\s*[-*+]\s+\[ \]\s+(.+)$/.exec(l.text);
    if (make && box && !hasRef && isActive) deco.push(Decoration.widget({ widget: new TaskifyWidget(l.from, box[1].trim()), side: 1 }).range(l.to));
  }
  return Decoration.set(deco, true);
}

const livePreview = StateField.define<DecorationSet>({
  create: build,
  update: (v, tr) => (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus)) ? build(tr.state) : v),
  provide: (f) => EditorView.decorations.from(f),
});

/** 手書きのハイライト。効果で書き分けを渡すと、以後の入力は人が書いたものとして足していく。null で消す */
export const setAuthorship = StateEffect.define<Attribution | null>();
const humanMark = Decoration.mark({ class: "cm-lp-human" });
const humanDeco = (attr: Attribution | null) =>
  attr ? Decoration.set(humanRanges(attr).map((r) => humanMark.range(r.from, r.to)), true) : Decoration.none;
const humanHighlight = StateField.define<{ attr: Attribution | null; deco: DecorationSet }>({
  create: () => ({ attr: null, deco: Decoration.none }),
  update: (v, tr) => {
    let attr = v.attr;
    let changed = false;
    for (const e of tr.effects)
      if (e.is(setAuthorship)) {
        attr = e.value;
        changed = true;
      }
    if (attr && tr.docChanged) changed = true;
    // 渡された版と今の本文の差、そのあとの入力は、この画面で人が書いたもの
    if (attr && changed) attr = nextVersion(attr, tr.state.doc.toString(), true);
    return changed ? { attr, deco: humanDeco(attr) } : v;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

const theme = EditorView.theme({
  ".cm-lp-human": { backgroundColor: "var(--color-yellow-soft)", boxShadow: "inset 0 -2px 0 color-mix(in srgb, var(--color-orange) 45%, transparent)", borderRadius: "2px" },
  "&": { fontSize: "15px", minWidth: "0", maxWidth: "100%", color: "var(--color-ink)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { minWidth: "0", fontFamily: "var(--font-sans)", lineHeight: "1.75", overflow: "visible" },
  ".cm-content": { minWidth: "0", flexShrink: "1", padding: "4px 0 40vh", caretColor: "var(--color-ink)" },
  ".cm-line": { padding: "0" },
  ".cm-cursor": { borderLeftColor: "var(--color-ink)", borderLeftWidth: "2px" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "color-mix(in srgb, var(--color-blue) 22%, transparent) !important" },
  ".cm-placeholder": { color: "var(--color-mute)" },
  ".cm-lp-h": { fontWeight: "700", color: "var(--color-ink)", letterSpacing: "-0.01em" },
  ".cm-lp-h1": { fontSize: "1.6em", lineHeight: "1.35", paddingTop: "0.5em" },
  ".cm-lp-h2": { fontSize: "1.35em", lineHeight: "1.4", paddingTop: "0.45em" },
  ".cm-lp-h3": { fontSize: "1.15em", paddingTop: "0.35em" },
  ".cm-lp-h4, .cm-lp-h5, .cm-lp-h6": { fontSize: "1em", paddingTop: "0.3em" },
  ".cm-lp-strong": { fontWeight: "700" },
  ".cm-lp-em": { fontStyle: "italic" },
  ".cm-lp-strike": { textDecoration: "line-through", color: "var(--color-mute)" },
  ".cm-lp-code": { fontFamily: "var(--font-mono)", fontSize: "0.86em", backgroundColor: "var(--color-chip)", borderRadius: "4px", padding: "0.1em 0.3em" },
  ".cm-lp-link": { color: "var(--color-blue)", textDecoration: "underline", textDecorationColor: "color-mix(in srgb, var(--color-blue) 40%, transparent)", textUnderlineOffset: "3px" },
  ".cm-lp-link-raw": { color: "var(--color-mute)" },
  // 枠・背景なし。メモの幅いっぱいに、文章の続きとして置く
  ".cm-lp-box": { margin: "0.4em 0", overflow: "hidden" },
  ".cm-lp-box iframe": { display: "block", width: "100%", border: "0" },
  ...jsonBoxTheme,
  ".cm-lp-box-edit": { display: "block", marginLeft: "auto", minHeight: "26px", padding: "0 4px", border: "0", fontSize: "11.5px", color: "var(--color-mute)", background: "transparent", opacity: "0.45", transition: "opacity .15s" },
  ".cm-lp-box:hover .cm-lp-box-edit, .cm-lp-box-edit:focus-visible": { opacity: "1" },
  ".cm-lp-img": { display: "block", margin: "0.4em 0" },
  ".cm-lp-img img": { display: "block", maxWidth: "100%", maxHeight: "70vh", borderRadius: "8px" },
  ".cm-lp-img-missing": { display: "block", margin: "0.4em 0", padding: "0.6em 0.8em", borderRadius: "8px", fontSize: "0.85em", backgroundColor: "var(--color-chip)", color: "var(--color-mute)" },
  ".cm-lp-bullet": { display: "inline-block", width: "1em", color: "var(--color-mute)", textAlign: "center", fontWeight: "700" },
  ".cm-lp-listmark": { color: "var(--color-mute)" },
  ".cm-lp-check": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "1.05em",
    height: "1.05em",
    margin: "0 0.35em 0 0.05em",
    verticalAlign: "-0.15em",
    border: "1.5px solid var(--color-line-2)",
    borderRadius: "4px",
    fontSize: "0.8em",
    fontWeight: "700",
    cursor: "pointer",
    color: "var(--color-paper)",
  },
  ".cm-lp-check.is-checked": { backgroundColor: "var(--color-ink)", borderColor: "var(--color-ink)" },
  ".cm-lp-done": { color: "var(--color-mute)", textDecoration: "line-through" },
  ".cm-lp-quote": { borderLeft: "3px solid var(--color-line-2)", paddingLeft: "0.9em !important", color: "var(--color-ink-2)" },
  ".cm-lp-hr": { display: "inline-block", width: "100%", height: "1px", verticalAlign: "middle", backgroundColor: "var(--color-line-2)" },
  ".cm-lp-codeblock": { fontFamily: "var(--font-mono)", fontSize: "0.84em", backgroundColor: "var(--color-chip)", padding: "0 0.8em !important" },
  ".cm-lp-copy": { float: "right", marginLeft: "0.6em", border: "0", borderRadius: "6px", padding: "0 0.6em", fontFamily: "inherit", fontSize: "0.85em", lineHeight: "1.6", color: "var(--color-ink-2)", backgroundColor: "var(--color-panel)", cursor: "pointer" },
  ".cm-lp-fence": { color: "var(--color-mute)" },
  ".cm-lp-fence-quiet": { fontSize: "0.7em", lineHeight: "1.6" },
  ".cm-lp-table-raw": { fontFamily: "var(--font-mono)", fontSize: "0.84em", color: "var(--color-ink-2)" },
  ".cm-lp-table": { margin: "0.4em 0", maxWidth: "100%", overflowX: "auto", overscrollBehaviorX: "contain", WebkitOverflowScrolling: "touch", cursor: "text" },
  ".cm-lp-table table": { borderCollapse: "collapse", fontSize: "0.88em", width: "max-content", minWidth: "50%" },
  ".cm-lp-table th, .cm-lp-table td": { border: "1px solid var(--color-line)", padding: "0.3em 0.7em", textAlign: "left", verticalAlign: "top", maxWidth: "26rem" },
  ".cm-lp-taskref": {
    display: "inline-flex",
    alignItems: "baseline",
    gap: "0.15em",
    maxWidth: "100%",
    padding: "0 0.45em",
    borderRadius: "6px",
    backgroundColor: "var(--color-blue-soft)",
    color: "var(--color-blue)",
    textDecoration: "none",
    cursor: "pointer",
    fontSize: "0.92em",
  },
  ".cm-lp-taskref-id": { fontFamily: "var(--font-mono)", fontSize: "0.85em", opacity: "0.8", whiteSpace: "nowrap", flex: "none" },
  ".cm-lp-taskref.is-done": { backgroundColor: "var(--color-chip)", color: "var(--color-mute)", textDecoration: "line-through" },
  ".cm-lp-taskref.is-doing": { backgroundColor: "var(--color-lime-soft)", color: "var(--color-lime-ink)" },
  ".cm-lp-taskref.is-missing": { backgroundColor: "var(--color-orange-soft)", color: "var(--color-orange-ink)" },
  ".cm-lp-taskref-raw": { color: "var(--color-blue)" },
  ".cm-lp-taskify": {
    marginLeft: "0.6em",
    padding: "0 0.5em",
    border: "1px solid var(--color-line-2)",
    borderRadius: "999px",
    background: "var(--color-panel)",
    color: "var(--color-ink-2)",
    fontSize: "0.78em",
    cursor: "pointer",
  },
  ".cm-lp-table th": { backgroundColor: "var(--color-chip)", fontWeight: "700" },
});

/** 箇条書き・チェック・番号の続きで Enter したら、次の行に同じ記号を付ける（空の項目で Enter なら記号を消す） */
function continueList(view: EditorView): boolean {
  const { state } = view;
  const r = state.selection.main;
  if (!r.empty) return false;
  const l = state.doc.lineAt(r.head);
  const m = /^(\s*)([-*+]|(\d+)[.)])(\s+)(\[[ xX]\]\s+)?/.exec(l.text);
  if (!m || r.head < l.from + m[0].length) return false;
  if (l.text.slice(m[0].length).trim() === "") {
    view.dispatch({ changes: { from: l.from, to: l.to, insert: "" } });
    return true;
  }
  const next = m[3] ? `${Number(m[3]) + 1}${m[2].slice(-1)}` : m[2];
  const insert = `\n${m[1]}${next}${m[4]}${m[5] ? "[ ] " : ""}`;
  view.dispatch({ changes: { from: r.head, insert }, selection: { anchor: r.head + insert.length }, scrollIntoView: true });
  return true;
}

export function memoExtensions(onChange: (text: string) => void, hint: string, makeTask: ((title: string) => Promise<string | null>) | null = null): Extension[] {
  return [
    makeTaskFacet.of(makeTask),
    history(),
    keymap.of([{ key: "Enter", run: continueList }, indentWithTab, ...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage }),
    EditorView.lineWrapping,
    placeholder(hint),
    focused,
    focusTracker,
    livePreview,
    humanHighlight,
    theme,
    EditorView.contentAttributes.of({ "aria-label": "本文", autocapitalize: "sentences", spellcheck: "false" }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc.toString());
    }),
  ];
}

/** カーソルの位置に文を入れる（音声入力） */
export function insertAtCursor(view: EditorView, text: string) {
  const r = view.state.selection.main;
  const before = view.state.doc.sliceString(Math.max(0, r.from - 1), r.from);
  const insert = before && !/\s/.test(before) ? ` ${text}` : text;
  view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: r.from + insert.length } });
  view.focus();
}

/** メモの右下ボタンで入れられる Markdown の種類 */
export type MdKind = "list" | "ol" | "check" | "heading" | "quote" | "code" | "html" | "json" | "hr" | "table";

/** 行の頭につける印 */
const LINE_PREFIX: Partial<Record<MdKind, string>> = { list: "- ", ol: "1. ", check: "- [ ] ", heading: "## ", quote: "> " };
/** 行の頭にすでにある印（字下げ・見出し・引用・チェック・箇条・番号） */
const LINE_MARK = /^(\s*)(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|(\d{1,9})[.)]\s+)?/;
const kindOfMark = (mark: string): MdKind | null =>
  !mark ? null : mark.startsWith("#") ? "heading" : mark.startsWith(">") ? "quote" : /\[[ xX]\]/.test(mark) ? "check" : /^\d/.test(mark) ? "ol" : "list";

export type MdEdit = { from: number; to: number; insert: string; anchor: number; head?: number };

/**
 * カーソルの位置に Markdown の形を入れるときの編集（文字列だけで決める。画面は insertMarkdown）。
 * 行の形（リスト・番号・チェック・見出し・引用）: 空の行ならその行に印を置く。文のある行は、その行を
 * その形に変える（ほかの印があれば置き換える）。すでに同じ形の行なら、次の行に新しい項目を始める。
 * 何行か選んでいれば、文のある行を全部その形にする。
 * かたまり（コード・区切り線・表）: 前後に改行を足して、独立した行として入れる。
 */
export function markdownEdit(doc: string, from: number, to: number, kind: MdKind): MdEdit {
  const lineStartOf = (p: number) => doc.lastIndexOf("\n", p - 1) + 1;
  const lineEndOf = (p: number) => {
    const i = doc.indexOf("\n", p);
    return i < 0 ? doc.length : i;
  };
  const prefix = LINE_PREFIX[kind];

  if (prefix !== undefined) {
    const start = lineStartOf(from);
    const end = lineEndOf(to);
    const lines = doc.slice(start, end).split("\n");
    if (lines.length > 1) {
      let n = 0;
      const insert = lines
        .map((l) => {
          if (!l.trim()) return l;
          const m = LINE_MARK.exec(l)!;
          n += 1;
          return `${m[1]}${kind === "ol" ? `${n}. ` : prefix}${l.slice(m[0].length)}`;
        })
        .join("\n");
      return { from: start, to: end, insert, anchor: start + insert.length };
    }
    const line = lines[0];
    const m = LINE_MARK.exec(line)!;
    const indent = m[1];
    const mark = m[2] ?? "";
    const text = line.slice(m[0].length);
    if (!text.trim() && !mark) {
      // 空の行: 印だけ置く
      const insert = `${line}${prefix}`;
      return { from: start, to: end, insert, anchor: start + insert.length };
    }
    if (kindOfMark(mark) === kind && kind !== "heading" && kind !== "quote") {
      // 同じ形の行: 下に次の項目を始める
      const next = kind === "ol" ? `${Number(m[3]) + 1}. ` : prefix;
      const insert = `\n${indent}${next}`;
      return { from: end, to: end, insert, anchor: end + insert.length };
    }
    // 文のある行をこの形に変える（カーソルは文の中の同じ位置に残す）
    const head = `${indent}${prefix}`;
    const caretInText = Math.max(0, from - start - m[0].length);
    return { from: start, to: start + m[0].length, insert: head, anchor: start + head.length + Math.min(caretInText, text.length) };
  }

  const sel = doc.slice(from, to);
  const head = from > 0 && doc[from - 1] !== "\n" ? "\n" : "";
  const tail = to < doc.length && doc[to] !== "\n" ? "\n" : "";
  if (kind === "code" || kind === "html" || kind === "json") {
    const open = `${head}\`\`\`${kind === "code" ? "" : kind}\n`;
    // 選んだ文字が無い html / json は、箱の中にカーソルを置く
    const body = sel || (kind === "json" ? "{}" : "");
    return { from, to, insert: `${open}${body}\n\`\`\`${tail}`, anchor: from + open.length + (sel ? sel.length : kind === "json" ? 1 : 0) };
  }
  if (kind === "hr") {
    // 文の行のすぐ下の --- は見出しになるので、上に空の行をはさむ
    const prevLine = head ? doc.slice(lineStartOf(from), from) : from > 0 ? doc.slice(lineStartOf(from - 1), from - 1) : "";
    const gap = prevLine.trim() ? "\n" : "";
    const insert = `${head}${gap}---\n`;
    return { from, to: from, insert, anchor: from + insert.length };
  }
  // 表: 2列の型を入れ、最初の見出しのマスを選んでおく
  const cell = "項目";
  const open = `${head}${sel ? `${sel}\n` : ""}| `;
  const insert = `${open}${cell} | ${cell} |\n| --- | --- |\n|  |  |${tail}`;
  return { from, to, insert, anchor: from + open.length, head: from + open.length + cell.length };
}

/** カーソルの位置に Markdown の形を入れる（メモの右下ボタン） */
export function insertMarkdown(view: EditorView, kind: MdKind) {
  const r = view.state.selection.main;
  const e = markdownEdit(view.state.doc.toString(), r.from, r.to, kind);
  view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.anchor, head: e.head ?? e.anchor } });
  view.focus();
}

export { build as buildLivePreview, setFocus as focusEffect };
