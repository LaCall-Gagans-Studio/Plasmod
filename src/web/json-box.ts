// メモの ```json の箱。JSON を、左に項目名・右に値の二列の読み物にして見せる（値ごとにコピー・折りたたみ）。DOM だけで作り、枠（iframe）は使わない。
// 見た目は旧版（Moss: やわらかい角）と新版（Cobalt: 小さな角・線・青の見出し）の両方に合わせる。
// 値は textContent で入れるので、JSON の中の文字列が HTML として解釈されることはない。

export type JsonParse = { ok: true; value: unknown } | { ok: false; message: string };

/** 読めない場所の文字位置を探す（エンジンによってはエラーに位置が入らないため、自前で数える） */
export function errorOffset(src: string): number {
  let i = 0;
  const ws = () => {
    while (i < src.length && /[ \t\n\r]/.test(src[i])) i++;
  };
  const fail = (): never => {
    throw i;
  };
  const str = () => {
    i++;
    while (i < src.length && src[i] !== '"') {
      if (src[i] === "\\") {
        i++;
        if (src[i] === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(src.slice(i + 1, i + 5))) fail();
          i += 4;
        } else if (!/["\\/bfnrt]/.test(src[i] ?? "")) fail();
      } else if (src.charCodeAt(i) < 0x20) fail();
      i++;
    }
    if (src[i] !== '"') fail();
    i++;
  };
  const value = (): void => {
    ws();
    const c = src[i];
    if (c === "{") {
      i++;
      ws();
      if (src[i] === "}") return void i++;
      for (;;) {
        ws();
        if (src[i] !== '"') fail();
        str();
        ws();
        if (src[i] !== ":") fail();
        i++;
        value();
        ws();
        if (src[i] === ",") i++;
        else if (src[i] === "}") return void i++;
        else fail();
      }
    } else if (c === "[") {
      i++;
      ws();
      if (src[i] === "]") return void i++;
      for (;;) {
        value();
        ws();
        if (src[i] === ",") i++;
        else if (src[i] === "]") return void i++;
        else fail();
      }
    } else if (c === '"') str();
    else {
      const m = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(src.slice(i));
      if (!m) fail();
      else i += m[0].length;
    }
  };
  try {
    value();
    ws();
    return i < src.length ? i : -1;
  } catch (e) {
    return typeof e === "number" ? e : 0;
  }
}

/** JSON を読む。失敗したら、直す手がかり（どこで失敗したか）を日本語で返す */
export function parseJson(src: string): JsonParse {
  if (!src.trim()) return { ok: false, message: "中身がありません" };
  try {
    return { ok: true, value: JSON.parse(src) };
  } catch {
    const at = Math.max(0, errorOffset(src));
    const before = src.slice(0, at);
    const line = before.split("\n").length;
    const col = at - before.lastIndexOf("\n");
    return { ok: false, message: `${line} 行目 ${col} 文字目あたりで読めません` };
  }
}

export const prettyJson = (v: unknown) => JSON.stringify(v, null, 2);
export const compactJson = (v: unknown) => JSON.stringify(v);

type Kind = "string" | "number" | "boolean" | "null" | "array" | "object";
export const kindOf = (v: unknown): Kind =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : (typeof v as "string" | "number" | "boolean");

/** 閉じているときに出す要約（3 件 / 3 項目） */
export const summaryOf = (v: unknown): string => {
  if (Array.isArray(v)) return `${v.length} 件`;
  if (v && typeof v === "object") return `${Object.keys(v).length} 項目`;
  return "";
};

/** 「a.b[0].c」のような場所の文字。キーが記号を含むときは ["…"] にする */
export const pathOf = (parent: string, key: string | number): string =>
  typeof key === "number" ? `${parent}[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? (parent ? `${parent}.${key}` : key) : `${parent}[${JSON.stringify(key)}]`;

/** 深さがこの値より下は、最初は閉じておく */
const OPEN_DEPTH = 3;
/** 項目がこの数を超える入れ物は、最初は閉じておく */
const OPEN_ITEMS = 40;
/** 短い値だけの配列は、この数まで「タグ」で並べる */
const CHIP_MAX = 30;
const CHIP_LEN = 24;
/** カードの見出しに使う項目名（先に見つかったもの） */
const TITLE_KEYS = ["name", "title", "label", "名前", "名称", "タイトル", "件名", "id"];

type Copy = (text: string, done: (ok: boolean) => void) => void;
type Fold = { setOpen: (open: boolean) => void };
type Ctx = { copy: Copy; folds: Fold[] };

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/** コピーの結果を、押した場所の行に一瞬だけ見せる */
function flash(b: HTMLElement, ok: boolean) {
  const host = b.closest(".jb-v, .jb-li, .jb-k, .jb-card-head");
  b.classList.toggle("is-done", ok);
  b.classList.toggle("is-fail", !ok);
  host?.classList.toggle("is-copied", ok);
  setTimeout(() => {
    b.classList.remove("is-done", "is-fail");
    host?.classList.remove("is-copied");
  }, 1100);
}

/** 道具の列の文字ボタン（全部ひらく・全部たたむ・全体をコピー） */
function textButton(label: string, aria: string, copy: Copy | null, text: () => string, onClick?: () => void): HTMLButtonElement {
  const b = el("button", "jb-tbtn", label);
  b.type = "button";
  b.setAttribute("aria-label", aria);
  // エディタにフォーカス・カーソル移動を奪わせない
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (onClick) return onClick();
    copy?.(text(), (ok) => {
      b.textContent = ok ? "コピーした" : "できなかった";
      flash(b, ok);
      setTimeout(() => (b.textContent = label), 1100);
    });
  });
  return b;
}

const ICON = {
  copy: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V3.9c0-.8-.6-1.4-1.4-1.4H3.9c-.8 0-1.4.6-1.4 1.4v5.2c0 .8.6 1.4 1.4 1.4h1.6"/></svg>',
  done: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.6l3 3L12.8 4.6"/></svg>',
};

/** 値や入れ物をコピーする小さなアイコンのボタン。押すと check に変わる */
function copyButton(aria: string, copy: Copy, text: () => string): HTMLButtonElement {
  const b = el("button", "jb-copy");
  b.type = "button";
  b.title = aria;
  b.setAttribute("aria-label", aria);
  b.innerHTML = ICON.copy; // 固定の図（値は入らない）
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    copy(text(), (ok) => {
      b.innerHTML = ok ? ICON.done : ICON.copy;
      flash(b, ok);
      setTimeout(() => (b.innerHTML = ICON.copy), 1100);
    });
  });
  return b;
}

const isContainer = (v: unknown) => v !== null && typeof v === "object";
const isEmpty = (v: unknown) => (Array.isArray(v) ? v.length === 0 : Object.keys(v as object).length === 0);
const plainText = (v: unknown) => (typeof v === "string" ? v : String(v));

/** 葉（文字・数・真偽・null）の見た目。引用符は付けない */
function leaf(value: unknown): HTMLElement {
  const kind = kindOf(value);
  if (kind === "string") return value === "" ? el("span", "jb-empty", "（空）") : el("span", "jb-str", value as string);
  if (kind === "null") return el("span", "jb-empty", "—");
  if (kind === "boolean") return el("span", `jb-bool ${value ? "is-true" : "is-false"}`, String(value));
  return el("span", "jb-num", String(value));
}

/** 値ごとの操作。コピーのアイコンは常に見え、場所は行にポインタが乗ったときだけ出る */
function actionsFor(path: string, value: unknown, ctx: Ctx): { box: HTMLElement; copy: HTMLButtonElement } {
  const box = el("span", "jb-actions");
  if (path) {
    const p = textButton("場所", "場所をコピー", ctx.copy, () => path);
    p.classList.add("jb-path");
    box.append(p);
  }
  const copy = copyButton(isContainer(value) ? "この部分をコピー" : "値をコピー", ctx.copy, () => (isContainer(value) ? prettyJson(value) : plainText(value)));
  box.append(copy);
  return { box, copy };
}

const chevron = () => {
  const t = el("button", "jb-toggle");
  t.type = "button";
  t.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';
  t.addEventListener("mousedown", (e) => e.preventDefault());
  return t;
};

/** 折りたたみの仕組み。開くまで中の DOM は作らない */
function makeFold(value: unknown, path: string, depth: number, ctx: Ctx, root: HTMLElement, toggle: HTMLButtonElement, sum: HTMLElement, host: HTMLElement) {
  const count = Array.isArray(value) ? value.length : Object.keys(value as object).length;
  let built = false;
  const setOpen = (o: boolean) => {
    if (o && !built) {
      built = true;
      host.append(block(value, path, depth + 1, ctx));
    }
    root.classList.toggle("is-open", o);
    toggle.setAttribute("aria-expanded", String(o));
    toggle.setAttribute("aria-label", o ? "たたむ" : "ひらく");
    sum.hidden = false;
    host.hidden = !o;
  };
  toggle.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(!root.classList.contains("is-open"));
  });
  ctx.folds.push({ setOpen });
  setOpen(depth < OPEN_DEPTH && count <= OPEN_ITEMS);
}

/** 入れ物の中身: オブジェクトは二列の表、配列はタグ・一覧・カード */
function block(value: unknown, path: string, depth: number, ctx: Ctx): HTMLElement {
  if (!Array.isArray(value)) {
    const grid = el("div", "jb-grid");
    for (const [k, v] of Object.entries(value as object)) grid.append(item(k, v, pathOf(path, k), depth, ctx));
    return grid;
  }
  const chips = value.length > 0 && value.length <= CHIP_MAX && value.every((v) => !isContainer(v) && v !== "" && v !== null && String(v).length <= CHIP_LEN && !String(v).includes("\n"));
  if (chips) {
    const wrap = el("div", "jb-chips");
    // タグも1つずつ押してコピーできる
    for (const v of value) {
      const c = el("button", `jb-chip is-${kindOf(v)}`, plainText(v));
      c.type = "button";
      c.title = "コピー";
      c.setAttribute("aria-label", `${plainText(v)} をコピー`);
      c.addEventListener("mousedown", (e) => e.preventDefault());
      c.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        ctx.copy(plainText(v), (ok) => flash(c, ok));
      });
      wrap.append(c);
    }
    return wrap;
  }
  const list = el("div", "jb-list");
  value.forEach((v, i) => list.append(entry(v, i, pathOf(path, i), depth, ctx)));
  return list;
}

/** 二列の1行: 左に項目名、縦線をはさんで右に値。値は押すだけでコピーできる */
function item(key: string, value: unknown, path: string, depth: number, ctx: Ctx): HTMLElement {
  const row = el("div", "jb-item");
  const k = el("div", "jb-k");
  const label = el("span", "jb-label", key);
  label.title = key;
  const { box, copy } = actionsFor(path, value, ctx);
  if (!isContainer(value) || isEmpty(value)) {
    const v = el("div", "jb-v");
    k.append(label);
    v.append(isContainer(value) ? el("span", "jb-empty", "（なし）") : leaf(value), box);
    if (!isContainer(value)) {
      v.classList.add("is-pressable");
      v.addEventListener("click", () => copy.click());
    }
    row.append(k, v);
    return row;
  }
  // 入れ物は、全幅の見出し行（項目名・件数・コピー）の下に節として開く
  row.classList.add("is-group");
  const toggle = chevron();
  const sum = el("span", "jb-count", summaryOf(value));
  const host = el("div", "jb-nest");
  k.append(toggle, label, sum, box);
  makeFold(value, path, depth, ctx, row, toggle, sum, host);
  k.addEventListener("click", () => toggle.click());
  row.append(k, host);
  return row;
}

/** 配列の1つ分: 葉は一覧の1行、入れ物はカード */
function entry(value: unknown, index: number, path: string, depth: number, ctx: Ctx): HTMLElement {
  const no = el("span", "jb-no", String(index + 1).padStart(2, "0"));
  const { box, copy } = actionsFor(path, value, ctx);
  if (!isContainer(value)) {
    const li = el("div", "jb-li is-pressable");
    li.append(no, leaf(value), box);
    li.addEventListener("click", () => copy.click());
    return li;
  }
  const card = el("div", "jb-card");
  const head = el("div", "jb-card-head");
  const toggle = chevron();
  const sum = el("span", "jb-count", summaryOf(value));
  const host = el("div", "jb-card-body");
  const title = !Array.isArray(value) ? TITLE_KEYS.map((t) => (value as Record<string, unknown>)[t]).find((t) => typeof t === "string" && t !== "") : undefined;
  head.append(toggle, no);
  if (typeof title === "string") head.append(el("span", "jb-title", title));
  head.append(sum, box);
  card.append(head, host);
  if (isEmpty(value)) {
    toggle.disabled = true;
    sum.textContent = "（なし）";
    host.hidden = true;
    return card;
  }
  makeFold(value, path, depth, ctx, card, toggle, sum, host);
  head.addEventListener("click", () => toggle.click());
  return card;
}

/** JSON の箱の中身（道具の列＋二列の本文）を作る。読めなければ、理由と元の文字を出す */
export function renderJsonBox(source: string, copy: Copy): HTMLElement {
  const root = el("div", "jb");
  const r = parseJson(source);
  const bar = el("div", "jb-bar");
  if (!r.ok) {
    root.classList.add("is-error");
    bar.append(el("span", "jb-badge", "JSON エラー"), el("span", "jb-msg", r.message));
    const actions = el("span", "jb-tools");
    actions.append(textButton("コピー", "元の文字をコピー", copy, () => source));
    bar.append(actions);
    root.append(bar, el("pre", "jb-raw", source));
    return root;
  }
  const ctx: Ctx = { copy, folds: [] };
  const body = el("div", "jb-body");
  const v = r.value;
  if (isContainer(v)) body.append(isEmpty(v) ? el("span", "jb-empty", "（なし）") : block(v, "", 0, ctx));
  else body.append(leaf(v));
  bar.append(el("span", "jb-msg", isContainer(v) ? summaryOf(v) : ""));
  const tools = el("span", "jb-tools");
  if (ctx.folds.length) {
    tools.append(
      textButton("すべてひらく", "すべてひらく", null, () => "", () => { for (const f of ctx.folds) f.setOpen(true); }),
      textButton("すべてたたむ", "すべてたたむ", null, () => "", () => { for (const f of ctx.folds) f.setOpen(false); }),
    );
  }
  tools.append(textButton("全体をコピー", "整形してコピー", copy, () => prettyJson(v)));
  bar.append(tools);
  root.append(bar, body);
  return root;
}

const J = ".cm-lp-jbox";
const SANS = "var(--font-sans)";
const MONO = "var(--font-mono)";
// 角の丸みは、旧版（Moss）はやわらかく、新版（Cobalt）は小さな角。styles.css の --radius-* に従う（無いときは Tailwind の既定）
const R_BOX = "var(--radius-2xl, 1rem)";
const R_MID = "var(--radius-xl, 0.75rem)";
const R_SM = "var(--radius-md, 0.375rem)";
const R_PILL = "var(--radius-pill, 9999px)";
// 場所のボタンは、その行にポインタが乗ったときだけ出す
const PATH_SHOW = [".jb-item:not(.is-group):hover", ".jb-item.is-group > .jb-k:hover", ".jb-li:hover", ".jb-card-head:hover"].map((r) => `${J} ${r} .jb-path`).join(", ");

/** 箱の見た目（CodeMirror の theme に混ぜる）。Moss / Cobalt の違いは、色と --radius-* と、styles.css の「json の箱」の上書きで出す */
export const jsonBoxTheme = {
  [J]: { margin: "0.8em 0", border: "1px solid var(--color-line)", borderRadius: R_BOX, overflow: "hidden", backgroundColor: "var(--color-panel)", fontFamily: SANS, fontSize: "1.02em", lineHeight: "1.6", color: "var(--color-ink)", boxShadow: "0 1px 2px rgb(23 23 26 / 0.04), 0 10px 24px -14px rgb(23 23 26 / 0.18)" },
  // 道具の列: 左に件数、右は枠のない文字のボタン
  [`${J} .jb-bar`]: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.25em 0.9em", padding: "7px 14px", borderBottom: "1px solid var(--color-line)", backgroundColor: "var(--color-panel-2)", minHeight: "38px" },
  [`${J} .jb-badge`]: { padding: "0 0.65em", borderRadius: R_PILL, fontSize: "0.78em", fontWeight: "700", letterSpacing: "0.04em", color: "var(--color-red-ink)", backgroundColor: "var(--color-red-soft)" },
  [`${J} .jb-msg`]: { flex: "1 1 auto", minWidth: "0", color: "var(--color-mute)", fontSize: "0.8em", fontWeight: "600", letterSpacing: "0.05em" },
  [`${J} .jb-tools`]: { display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "2px", marginLeft: "auto" },
  [`${J} .jb-tbtn`]: { border: "0", borderRadius: R_SM, padding: "2px 8px", fontFamily: SANS, fontSize: "0.8em", fontWeight: "600", color: "var(--color-mute)", backgroundColor: "transparent", cursor: "pointer", transition: "color .12s, background-color .12s" },
  [`${J} .jb-tbtn:hover`]: { color: "var(--color-ink)", backgroundColor: "var(--color-chip)" },
  [`${J} .jb-tbtn.is-done`]: { color: "var(--color-lime-ink)" },
  [`${J} .jb-body`]: { padding: "0", overflowX: "auto" },
  // 二列の表: 左は項目名、細い縦線、右は値
  [`${J} .jb-grid`]: { display: "flex", flexDirection: "column" },
  [`${J} .jb-item`]: { display: "grid", gridTemplateColumns: "minmax(6em, 11em) minmax(0, 1fr)", borderTop: "1px solid var(--color-line)" },
  [`${J} .jb-body > .jb-grid > .jb-item:first-child, ${J} .jb-nest > .jb-grid > .jb-item:first-child, ${J} .jb-card-body > .jb-grid > .jb-item:first-child`]: { borderTop: "0" },
  [`${J} .jb-k`]: { display: "flex", alignItems: "baseline", gap: "0.45em", minWidth: "0", padding: "11px 14px", backgroundColor: "var(--color-panel-2)", borderRight: "1px solid var(--color-line)", color: "var(--color-mute)", fontSize: "0.84em", fontWeight: "600", letterSpacing: "0.02em" },
  [`${J} .jb-label`]: { overflowWrap: "anywhere" },
  [`${J} .jb-v`]: { display: "flex", alignItems: "baseline", gap: "0.7em", minWidth: "0", padding: "10px 12px 10px 16px", transition: "background-color .15s" },
  [`${J} .jb-v > :first-child`]: { flex: "1 1 auto", minWidth: "0" },
  [`${J} .is-pressable`]: { cursor: "copy" },
  [`${J} .is-pressable:hover`]: { backgroundColor: "var(--color-panel-2)" },
  [`${J} .is-copied`]: { backgroundColor: "var(--color-lime-soft)" },
  // 入れ物の節: 全幅の見出し行の下に、入れ子の表を細い案内線つきで開く
  [`${J} .jb-item.is-group`]: { display: "block" },
  [`${J} .jb-item.is-group > .jb-k`]: { alignItems: "center", borderRight: "0", cursor: "pointer", padding: "9px 12px 9px 10px", color: "var(--color-ink)", fontSize: "0.9em", fontWeight: "700" },
  [`${J} .jb-item.is-group > .jb-k:hover`]: { backgroundColor: "var(--color-chip)" },
  [`${J} .jb-item.is-group.is-open > .jb-k`]: { borderBottom: "1px solid var(--color-line)" },
  [`${J} .jb-nest`]: { marginLeft: "18px", borderLeft: "1px solid var(--color-line-2)" },
  [`${J} .jb-nest .jb-item`]: { gridTemplateColumns: "minmax(5em, 9.5em) minmax(0, 1fr)" },
  [`${J} .jb-toggle`]: { flex: "none", display: "inline-flex", alignItems: "center", justifyContent: "center", width: "1.4em", height: "1.4em", border: "0", borderRadius: R_SM, background: "transparent", color: "var(--color-mute)", cursor: "pointer", padding: "0", transition: "transform .14s" },
  [`${J} .jb-toggle:disabled`]: { visibility: "hidden" },
  [`${J} .is-open > .jb-k > .jb-toggle, ${J} .is-open > .jb-card-head > .jb-toggle`]: { transform: "rotate(90deg)", color: "var(--color-lime-ink)" },
  [`${J} .jb-count`]: { color: "var(--color-mute)", fontSize: "0.86em", fontWeight: "500", fontVariantNumeric: "tabular-nums" },
  // 操作（コピーのアイコン・場所）
  [`${J} .jb-actions`]: { display: "inline-flex", alignItems: "center", gap: "4px", flex: "none", marginLeft: "auto" },
  [`${J} .jb-copy`]: { display: "inline-flex", alignItems: "center", justifyContent: "center", width: "26px", height: "26px", margin: "-3px 0", border: "0", borderRadius: R_SM, background: "transparent", color: "var(--color-mute)", opacity: "0.5", cursor: "pointer", transition: "opacity .12s, color .12s, background-color .12s" },
  [`${J} .jb-copy:hover, ${J} .is-pressable:hover .jb-copy, ${J} .jb-k:hover .jb-copy, ${J} .jb-card-head:hover .jb-copy`]: { opacity: "1", color: "var(--color-ink)" },
  [`${J} .jb-copy:hover`]: { backgroundColor: "var(--color-chip)" },
  [`${J} .jb-copy.is-done`]: { opacity: "1", color: "var(--color-lime-ink)" },
  [`${J} .jb-path`]: { opacity: "0", padding: "1px 6px", fontSize: "0.74em", fontFamily: MONO },
  [PATH_SHOW]: { opacity: "1" },
  // 値
  [`${J} .jb-str`]: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--color-ink)" },
  [`${J} .jb-num`]: { fontFamily: MONO, fontSize: "0.94em", fontVariantNumeric: "tabular-nums", color: "var(--color-ink)", fontWeight: "600" },
  [`${J} .jb-bool`]: { display: "inline-flex", alignItems: "center", gap: "0.5em", fontFamily: MONO, fontSize: "0.9em", fontWeight: "600" },
  [`${J} .jb-bool::before`]: { content: '""', width: "0.6em", height: "0.6em", borderRadius: "50%", backgroundColor: "currentColor" },
  [`${J} .jb-bool.is-true`]: { color: "var(--color-lime-ink)" },
  [`${J} .jb-bool.is-false`]: { color: "var(--color-mute)" },
  [`${J} .jb-bool.is-false::before`]: { backgroundColor: "transparent", boxShadow: "inset 0 0 0 1.5px currentColor" },
  [`${J} .jb-empty`]: { color: "var(--color-mute)", opacity: "0.7", fontSize: "0.92em" },
  // 配列
  [`${J} .jb-chips`]: { display: "flex", flexWrap: "wrap", gap: "6px", padding: "11px 14px" },
  [`${J} .jb-chip`]: { border: "1px solid var(--color-line)", borderRadius: R_PILL, padding: "0.1em 0.85em", fontFamily: SANS, fontSize: "0.92em", color: "var(--color-ink-2)", backgroundColor: "var(--color-panel-2)", cursor: "copy", overflowWrap: "anywhere", textAlign: "left", transition: "background-color .12s, border-color .12s" },
  [`${J} .jb-chip:hover`]: { backgroundColor: "var(--color-chip)", borderColor: "var(--color-line-2)", color: "var(--color-ink)" },
  [`${J} .jb-chip.is-number`]: { fontFamily: MONO, fontVariantNumeric: "tabular-nums" },
  [`${J} .jb-chip.is-done`]: { color: "var(--color-lime-ink)", backgroundColor: "var(--color-lime-soft)", borderColor: "var(--color-lime-line)" },
  [`${J} .jb-list`]: { display: "flex", flexDirection: "column" },
  [`${J} .jb-li`]: { display: "flex", alignItems: "baseline", gap: "0.9em", padding: "10px 12px 10px 14px", borderTop: "1px solid var(--color-line)", transition: "background-color .15s" },
  [`${J} .jb-list > .jb-li:first-child`]: { borderTop: "0" },
  [`${J} .jb-li > :nth-child(2)`]: { flex: "1 1 auto", minWidth: "0" },
  [`${J} .jb-no`]: { flex: "none", fontFamily: MONO, fontSize: "0.78em", fontWeight: "600", color: "var(--color-mute)", fontVariantNumeric: "tabular-nums", letterSpacing: "0.04em" },
  [`${J} .jb-card`]: { borderTop: "1px solid var(--color-line)" },
  [`${J} .jb-list > .jb-card:first-child`]: { borderTop: "0" },
  [`${J} .jb-card-head`]: { display: "flex", alignItems: "center", gap: "0.6em", padding: "9px 12px 9px 10px", cursor: "pointer", backgroundColor: "var(--color-panel-2)", transition: "background-color .15s" },
  [`${J} .jb-card-head:hover`]: { backgroundColor: "var(--color-chip)" },
  [`${J} .jb-card.is-open > .jb-card-head`]: { borderBottom: "1px solid var(--color-line)" },
  [`${J} .jb-title`]: { fontWeight: "700", overflowWrap: "anywhere", minWidth: "0" },
  [`${J} .jb-raw`]: { margin: "0", padding: "12px 16px", overflowX: "auto", color: "var(--color-ink-2)", whiteSpace: "pre-wrap", fontFamily: MONO, fontSize: "0.88em" },
  // 狭い画面: 項目名を値の上に積む
  "@media (max-width: 560px)": {
    [`${J} .jb-item, ${J} .jb-nest .jb-item`]: { gridTemplateColumns: "minmax(0, 1fr)" },
    [`${J} .jb-k`]: { padding: "9px 14px 0", backgroundColor: "transparent", borderRight: "0", fontSize: "0.78em" },
    [`${J} .jb-item.is-group > .jb-k`]: { padding: "9px 12px 9px 10px", backgroundColor: "var(--color-panel-2)", fontSize: "0.9em" },
    [`${J} .jb-v`]: { padding: "2px 12px 10px 14px" },
    [`${J} .jb-nest`]: { marginLeft: "12px" },
  },
  [`${J}-edit`]: { display: "block", width: "100%", minHeight: "34px", borderTop: "1px solid var(--color-line)", fontSize: "11.5px", color: "var(--color-mute)", background: "transparent" },
};
