// メモの ```json の箱。JSON を、左に項目名・右に値の二列の読み物にして見せる（折りたたみ・コピー付き）。DOM だけで作り、枠（iframe）は使わない。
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

function button(label: string, aria: string, copy: Copy | null, text: () => string, onClick?: () => void): HTMLButtonElement {
  const b = el("button", "jb-btn", label);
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
      b.classList.toggle("is-done", ok);
      setTimeout(() => {
        b.textContent = label;
        b.classList.remove("is-done");
      }, 1400);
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
  if (kind === "null") return el("span", "jb-empty", "なし");
  if (kind === "boolean") return el("span", `jb-bool ${value ? "is-true" : "is-false"}`, String(value));
  return el("span", "jb-num", String(value));
}

function actionsFor(path: string, value: unknown, ctx: Ctx): HTMLElement {
  const a = el("span", "jb-actions");
  if (path) a.append(button("場所", "場所をコピー", ctx.copy, () => path));
  a.append(isContainer(value) ? button("コピー", "この部分をコピー", ctx.copy, () => prettyJson(value)) : button("コピー", "値をコピー", ctx.copy, () => plainText(value)));
  return a;
}

/** 押した行だけ、操作（場所・コピー）を出したままにする（触る端末では hover が無いため） */
let picked: HTMLElement | null = null;
const select = (n: HTMLElement) => {
  picked?.classList.remove("is-picked");
  picked = picked === n ? null : n;
  picked?.classList.add("is-picked");
};

const chevron = () => {
  const t = el("button", "jb-toggle", "›");
  t.type = "button";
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
    sum.hidden = o;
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

/** 入れ物の中身: オブジェクトは二列の表、配列はタグ・箇条書き・カード */
function block(value: unknown, path: string, depth: number, ctx: Ctx): HTMLElement {
  if (!Array.isArray(value)) {
    const grid = el("div", "jb-grid");
    for (const [k, v] of Object.entries(value as object)) grid.append(item(k, v, pathOf(path, k), depth, ctx));
    return grid;
  }
  const chips = value.length > 0 && value.length <= CHIP_MAX && value.every((v) => !isContainer(v) && v !== "" && v !== null && String(v).length <= CHIP_LEN && !String(v).includes("\n"));
  if (chips) {
    const wrap = el("div", "jb-chips");
    for (const v of value) wrap.append(el("span", `jb-chip is-${kindOf(v)}`, plainText(v)));
    return wrap;
  }
  const list = el("div", "jb-list");
  value.forEach((v, i) => list.append(entry(v, i, pathOf(path, i), depth, ctx)));
  return list;
}

/** 二列の1行: 左に項目名、右に値 */
function item(key: string, value: unknown, path: string, depth: number, ctx: Ctx): HTMLElement {
  const row = el("div", "jb-item");
  const k = el("div", "jb-k");
  const v = el("div", "jb-v");
  const label = el("span", "jb-label", key);
  label.title = key;
  if (!isContainer(value) || isEmpty(value)) {
    k.append(label);
    v.append(isContainer(value) ? el("span", "jb-empty", "（なし）") : leaf(value));
    row.append(k, v, actionsFor(path, value, ctx));
    row.addEventListener("click", () => select(row));
    return row;
  }
  row.classList.add("is-group");
  const toggle = chevron();
  const sum = el("span", "jb-count", summaryOf(value));
  const host = el("div", "jb-nest");
  k.append(toggle, label, sum);
  v.append(host);
  makeFold(value, path, depth, ctx, row, toggle, sum, host);
  k.addEventListener("click", () => {
    select(row);
    toggle.click();
  });
  row.append(k, v, actionsFor(path, value, ctx));
  return row;
}

/** 配列の1つ分: 葉は箇条書き、入れ物はカード */
function entry(value: unknown, index: number, path: string, depth: number, ctx: Ctx): HTMLElement {
  if (!isContainer(value)) {
    const li = el("div", "jb-li");
    li.append(el("span", "jb-bullet", "•"), leaf(value), actionsFor(path, value, ctx));
    li.addEventListener("click", () => select(li));
    return li;
  }
  const card = el("div", "jb-card");
  const head = el("div", "jb-card-head");
  const toggle = chevron();
  const sum = el("span", "jb-count", summaryOf(value));
  const host = el("div", "jb-card-body");
  const title = !Array.isArray(value) ? TITLE_KEYS.map((t) => (value as Record<string, unknown>)[t]).find((t) => typeof t === "string" && t !== "") : undefined;
  head.append(toggle, el("span", "jb-no", String(index + 1)));
  if (typeof title === "string") head.append(el("span", "jb-title", title));
  head.append(sum, actionsFor(path, value, ctx));
  card.append(head, host);
  if (isEmpty(value)) {
    toggle.disabled = true;
    sum.textContent = "（なし）";
    host.hidden = true;
    return card;
  }
  makeFold(value, path, depth, ctx, card, toggle, sum, host);
  head.addEventListener("click", () => {
    select(head);
    toggle.click();
  });
  return card;
}

/** JSON の箱の中身（道具の列＋二列の本文）を作る。読めなければ、理由と元の文字を出す */
export function renderJsonBox(source: string, copy: Copy): HTMLElement {
  const root = el("div", "jb");
  const r = parseJson(source);
  const bar = el("div", "jb-bar");
  if (!r.ok) {
    root.classList.add("is-error");
    bar.append(el("span", "jb-badge is-error", "JSON エラー"), el("span", "jb-msg", r.message));
    const actions = el("span", "jb-actions is-bar");
    actions.append(button("コピー", "元の文字をコピー", copy, () => source));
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
  const actions = el("span", "jb-actions is-bar");
  if (ctx.folds.length) {
    actions.append(
      button("すべてひらく", "すべてひらく", null, () => "", () => { for (const f of ctx.folds) f.setOpen(true); }),
      button("すべてたたむ", "すべてたたむ", null, () => "", () => { for (const f of ctx.folds) f.setOpen(false); }),
    );
  }
  actions.append(button("コピー", "整形してコピー", copy, () => prettyJson(v)));
  bar.append(actions);
  root.append(bar, body);
  return root;
}

const SANS = "var(--font-sans)";
// 操作は、その行にポインタが乗った時・触った時だけ出す（入れ子の外側の行では出さない）
const SHOW = [
  ".jb-item:not(.is-group):hover > .jb-actions",
  ".jb-item.is-group > .jb-k:hover ~ .jb-actions",
  ".jb-li:hover > .jb-actions",
  ".jb-card-head:hover > .jb-actions",
  ".is-picked > .jb-actions",
  ".jb-item:focus-within > .jb-actions",
].map((r) => `.cm-lp-jbox ${r}`).join(", ");

/** 箱の見た目（CodeMirror の theme に混ぜる） */
export const jsonBoxTheme = {
  ".cm-lp-jbox": { margin: "0.6em 0", border: "1px solid var(--color-line)", borderRadius: "14px", overflow: "hidden", backgroundColor: "var(--color-panel)", fontFamily: SANS, fontSize: "0.94em", lineHeight: "1.7", color: "var(--color-ink)" },
  // 上の道具の列は目立たせない
  ".cm-lp-jbox .jb-bar": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5em", padding: "6px 12px", borderBottom: "1px solid var(--color-line)", backgroundColor: "var(--color-panel-2)", minHeight: "34px" },
  ".cm-lp-jbox .jb-badge": { padding: "0 0.6em", borderRadius: "999px", fontSize: "0.82em", fontWeight: "700", color: "var(--color-blue)", backgroundColor: "var(--color-blue-soft)" },
  ".cm-lp-jbox .jb-badge.is-error": { color: "var(--color-red-ink)", backgroundColor: "var(--color-red-soft)" },
  ".cm-lp-jbox .jb-msg": { flex: "1 1 auto", minWidth: "0", color: "var(--color-mute)", fontSize: "0.82em", letterSpacing: "0.02em" },
  ".cm-lp-jbox .jb-actions": { display: "inline-flex", gap: "4px", flex: "none", opacity: "0", transition: "opacity .12s" },
  ".cm-lp-jbox .jb-actions.is-bar": { opacity: "1", flexWrap: "wrap", marginLeft: "auto" },
  [SHOW]: { opacity: "1" },
  ".cm-lp-jbox .jb-btn": { border: "1px solid transparent", borderRadius: "999px", padding: "0 0.75em", minHeight: "22px", fontFamily: SANS, fontSize: "0.78em", lineHeight: "1.6", color: "var(--color-mute)", backgroundColor: "var(--color-chip)", cursor: "pointer" },
  ".cm-lp-jbox .jb-btn:hover": { color: "var(--color-ink)", borderColor: "var(--color-line-2)" },
  ".cm-lp-jbox .jb-btn.is-done": { color: "var(--color-lime-ink)", backgroundColor: "var(--color-lime-soft)", borderColor: "var(--color-lime-line)" },
  ".cm-lp-jbox .jb-body": { padding: "6px 14px 8px", overflowX: "auto" },
  // 二列: 左は項目名、右は値
  ".cm-lp-jbox .jb-grid": { display: "flex", flexDirection: "column" },
  ".cm-lp-jbox .jb-item": { position: "relative", display: "grid", gridTemplateColumns: "minmax(5.5em, 10em) minmax(0, 1fr)", columnGap: "1.1em", padding: "7px 0", borderTop: "1px solid var(--color-line)" },
  ".cm-lp-jbox .jb-grid > .jb-item:first-child": { borderTop: "0" },
  ".cm-lp-jbox .jb-item > .jb-actions": { position: "absolute", top: "6px", right: "0", backgroundColor: "var(--color-panel)", boxShadow: "-8px 0 8px var(--color-panel)" },
  ".cm-lp-jbox .jb-k": { display: "flex", alignItems: "baseline", gap: "0.2em", minWidth: "0", color: "var(--color-mute)", fontSize: "0.86em", fontWeight: "600", letterSpacing: "0.02em" },
  ".cm-lp-jbox .jb-label": { overflowWrap: "anywhere" },
  ".cm-lp-jbox .jb-v": { minWidth: "0" },
  // 入れ物は、見出しの下に二列の小さな節として開く
  ".cm-lp-jbox .jb-item.is-group": { display: "block" },
  ".cm-lp-jbox .jb-item.is-group > .jb-k": { alignItems: "center", gap: "0.45em", cursor: "pointer", color: "var(--color-ink-2)" },
  ".cm-lp-jbox .jb-nest": { margin: "5px 0 0 0.55em", paddingLeft: "0.95em", borderLeft: "2px solid var(--color-line)" },
  ".cm-lp-jbox .jb-nest .jb-item": { padding: "5px 0" },
  ".cm-lp-jbox .jb-toggle": { flex: "none", width: "1.1em", height: "1.4em", border: "0", background: "transparent", color: "var(--color-mute)", cursor: "pointer", padding: "0", fontSize: "1.15em", lineHeight: "1", transition: "transform .12s", textAlign: "center" },
  ".cm-lp-jbox .jb-toggle:disabled": { visibility: "hidden" },
  ".cm-lp-jbox .is-open > .jb-k > .jb-toggle, .cm-lp-jbox .is-open > .jb-card-head > .jb-toggle": { transform: "rotate(90deg)" },
  ".cm-lp-jbox .jb-count": { display: "inline-block", padding: "0 0.65em", borderRadius: "999px", fontSize: "0.8em", color: "var(--color-mute)", backgroundColor: "var(--color-chip)" },
  // 値
  ".cm-lp-jbox .jb-str": { whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--color-ink)" },
  ".cm-lp-jbox .jb-num": { fontVariantNumeric: "tabular-nums", color: "var(--color-orange-ink)", fontWeight: "600" },
  ".cm-lp-jbox .jb-bool": { display: "inline-block", padding: "0 0.65em", borderRadius: "999px", fontSize: "0.82em", fontWeight: "700" },
  ".cm-lp-jbox .jb-bool.is-true": { color: "var(--color-lime-ink)", backgroundColor: "var(--color-lime-soft)" },
  ".cm-lp-jbox .jb-bool.is-false": { color: "var(--color-mute)", backgroundColor: "var(--color-chip)" },
  ".cm-lp-jbox .jb-empty": { color: "var(--color-mute)", opacity: "0.75", fontSize: "0.9em" },
  // 配列
  ".cm-lp-jbox .jb-chips": { display: "flex", flexWrap: "wrap", gap: "5px", padding: "2px 0" },
  ".cm-lp-jbox .jb-chip": { padding: "0 0.75em", borderRadius: "999px", fontSize: "0.88em", color: "var(--color-ink-2)", backgroundColor: "var(--color-chip)", overflowWrap: "anywhere" },
  ".cm-lp-jbox .jb-chip.is-number": { color: "var(--color-orange-ink)", backgroundColor: "var(--color-orange-soft)", fontVariantNumeric: "tabular-nums" },
  ".cm-lp-jbox .jb-chip.is-boolean": { color: "var(--color-lime-ink)", backgroundColor: "var(--color-lime-soft)" },
  ".cm-lp-jbox .jb-list": { display: "flex", flexDirection: "column", gap: "8px", padding: "2px 0" },
  ".cm-lp-jbox .jb-li": { position: "relative", display: "flex", alignItems: "baseline", gap: "0.6em" },
  ".cm-lp-jbox .jb-li > .jb-actions": { position: "absolute", top: "0", right: "0", backgroundColor: "var(--color-panel)", boxShadow: "-8px 0 8px var(--color-panel)" },
  ".cm-lp-jbox .jb-bullet": { flex: "none", color: "var(--color-line-2)" },
  ".cm-lp-jbox .jb-card": { border: "1px solid var(--color-line)", borderRadius: "10px", backgroundColor: "var(--color-panel-2)" },
  ".cm-lp-jbox .jb-card-head": { display: "flex", alignItems: "center", gap: "0.5em", padding: "6px 10px", cursor: "pointer" },
  ".cm-lp-jbox .jb-card-head > .jb-actions": { marginLeft: "auto" },
  ".cm-lp-jbox .jb-card-body .jb-item": { padding: "6px 0" },
  ".cm-lp-jbox .jb-no": { flex: "none", minWidth: "1.6em", padding: "0 0.5em", borderRadius: "999px", textAlign: "center", fontSize: "0.78em", fontWeight: "700", fontVariantNumeric: "tabular-nums", color: "var(--color-blue)", backgroundColor: "var(--color-blue-soft)" },
  ".cm-lp-jbox .jb-title": { fontWeight: "700", overflowWrap: "anywhere", minWidth: "0" },
  ".cm-lp-jbox .jb-card-body": { padding: "0 12px 6px", borderTop: "1px solid var(--color-line)" },
  ".cm-lp-jbox .jb-raw": { margin: "0", padding: "10px 14px", overflowX: "auto", color: "var(--color-ink-2)", whiteSpace: "pre-wrap", fontFamily: "var(--font-mono)", fontSize: "0.88em" },
  "@media (max-width: 560px)": {
    ".cm-lp-jbox .jb-item": { gridTemplateColumns: "minmax(4.5em, 6.5em) minmax(0, 1fr)", columnGap: "0.8em" },
    ".cm-lp-jbox .jb-body": { padding: "4px 10px 6px" },
  },
  ".cm-lp-jbox-edit": { display: "block", width: "100%", minHeight: "32px", borderTop: "1px solid var(--color-line)", fontSize: "11.5px", color: "var(--color-mute)", background: "transparent" },
};
