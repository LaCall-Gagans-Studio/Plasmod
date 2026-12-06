// メモの ```json の箱。JSON を木にして見せる（折りたたみ・色分け・コピー）。DOM だけで作り、枠（iframe）は使わない。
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

/** 閉じているときに出す要約（{3} / [5]） */
export const summaryOf = (v: unknown): string => {
  if (Array.isArray(v)) return `${v.length} 件`;
  if (v && typeof v === "object") return `${Object.keys(v).length} 項目`;
  return "";
};

/** 「a.b[0].c」のような場所の文字。キーが記号を含むときは ["…"] にする */
export const pathOf = (parent: string, key: string | number): string =>
  typeof key === "number" ? `${parent}[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? (parent ? `${parent}.${key}` : key) : `${parent}[${JSON.stringify(key)}]`;

/** 深さがこの値より下は、最初は閉じておく */
const OPEN_DEPTH = 2;
/** 項目がこの数を超える入れ物は、最初は閉じておく */
const OPEN_ITEMS = 40;

type Copy = (text: string, done: (ok: boolean) => void) => void;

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

type NodeApi = { el: HTMLElement; setOpen: (open: boolean) => void };

function renderNode(value: unknown, key: string | number | null, path: string, depth: number, copy: Copy, all: NodeApi[]): HTMLElement {
  const kind = kindOf(value);
  const row = el("div", "jb-node");
  const head = el("div", "jb-row");
  const keyEl = (): HTMLElement | null => {
    if (key === null) return null;
    const k = el("span", typeof key === "number" ? "jb-idx" : "jb-key", typeof key === "number" ? String(key) : JSON.stringify(key));
    return k;
  };
  const copyBtn = (text: () => string, aria: string) => button("コピー", aria, copy, text);

  if (kind !== "array" && kind !== "object") {
    const k = keyEl();
    if (k) head.append(k, el("span", "jb-punct", ": "));
    const shown = kind === "string" ? JSON.stringify(value) : String(value);
    head.append(el("span", `jb-${kind}`, shown));
    const actions = el("span", "jb-actions");
    actions.append(copyBtn(() => (kind === "string" ? (value as string) : String(value)), "値をコピー"));
    head.append(actions);
    row.append(head);
    return row;
  }

  const isArr = kind === "array";
  const entries: [string | number, unknown][] = isArr ? (value as unknown[]).map((v, i) => [i, v]) : Object.entries(value as object);
  const [open, close] = isArr ? ["[", "]"] : ["{", "}"];
  const toggle = el("button", "jb-toggle") as HTMLButtonElement;
  toggle.type = "button";
  toggle.addEventListener("mousedown", (e) => e.preventDefault());
  const k = keyEl();
  const sum = el("span", "jb-sum", `${open} ${summaryOf(value)} ${close}`);
  const body = el("div", "jb-children");
  const tail = el("div", "jb-row jb-tail", close);
  head.append(toggle);
  if (k) head.append(k, el("span", "jb-punct", ": "));
  head.append(el("span", "jb-punct", open), sum);
  const actions = el("span", "jb-actions");
  if (path) actions.append(button("場所", "場所をコピー", copy, () => path));
  actions.append(copyBtn(() => prettyJson(value), "この部分をコピー"));
  head.append(actions);

  let built = false;
  const setOpen = (o: boolean) => {
    if (o && !built) {
      built = true;
      for (const [ck, cv] of entries) body.append(renderNode(cv, ck, pathOf(path, ck), depth + 1, copy, all));
    }
    row.classList.toggle("is-open", o);
    toggle.textContent = o ? "▾" : "▸";
    toggle.setAttribute("aria-expanded", String(o));
    toggle.setAttribute("aria-label", o ? "たたむ" : "ひらく");
    sum.hidden = o;
    body.hidden = !o;
    tail.hidden = !o;
  };
  toggle.addEventListener("click", (e) => {
    e.preventDefault();
    setOpen(!row.classList.contains("is-open"));
  });
  if (entries.length === 0) {
    toggle.disabled = true;
    toggle.textContent = "";
    sum.textContent = `${open}${close}`;
    body.hidden = tail.hidden = true;
    row.append(head, body, tail);
    return row;
  }
  all.push({ el: row, setOpen });
  row.append(head, body, tail);
  setOpen(depth < OPEN_DEPTH && entries.length <= OPEN_ITEMS);
  return row;
}

/** JSON の箱の中身（道具の列＋木）を作る。読めなければ、理由と元の文字を出す */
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
  const kind = kindOf(r.value);
  const all: NodeApi[] = [];
  const tree = el("div", "jb-tree");
  tree.append(renderNode(r.value, null, "", 0, copy, all));
  bar.append(el("span", "jb-badge", "JSON"), el("span", "jb-msg", kind === "array" || kind === "object" ? `${kind === "array" ? "配列" : "オブジェクト"} ・ ${summaryOf(r.value)}` : kind));
  const actions = el("span", "jb-actions is-bar");
  if (all.length) {
    actions.append(
      button("すべてひらく", "すべてひらく", null, () => "", () => { for (let i = 0; i < all.length; i++) all[i].setOpen(true); }),
      button("すべてたたむ", "すべてたたむ", null, () => "", () => { for (let i = 1; i < all.length; i++) all[i].setOpen(false); }),
    );
  }
  actions.append(button("1行でコピー", "1行にしてコピー", copy, () => compactJson(r.value)), button("整形してコピー", "整形してコピー", copy, () => prettyJson(r.value)));
  bar.append(actions);
  root.append(bar, tree);
  return root;
}

/** 箱の見た目（CodeMirror の theme に混ぜる） */
export const jsonBoxTheme = {
  ".cm-lp-jbox": { margin: "0.5em 0", border: "1px solid var(--color-line)", borderRadius: "10px", overflow: "hidden", backgroundColor: "var(--color-panel)", fontFamily: "var(--font-mono)", fontSize: "0.84em" },
  ".cm-lp-jbox .jb-bar": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5em", padding: "6px 10px", borderBottom: "1px solid var(--color-line)", backgroundColor: "var(--color-chip)", fontFamily: "system-ui, 'Noto Sans JP', sans-serif" },
  ".cm-lp-jbox .jb-badge": { padding: "0 0.6em", borderRadius: "999px", fontSize: "0.85em", fontWeight: "700", letterSpacing: "0.04em", color: "var(--color-blue)", backgroundColor: "var(--color-blue-soft)" },
  ".cm-lp-jbox .jb-badge.is-error": { color: "var(--color-red-ink)", backgroundColor: "var(--color-red-soft)" },
  ".cm-lp-jbox .jb-msg": { flex: "1 1 auto", minWidth: "0", color: "var(--color-mute)", fontSize: "0.9em" },
  ".cm-lp-jbox .jb-actions": { display: "inline-flex", gap: "4px", marginLeft: "auto", opacity: "0", transition: "opacity .12s" },
  ".cm-lp-jbox .jb-actions.is-bar": { opacity: "1", flexWrap: "wrap" },
  ".cm-lp-jbox .jb-row:hover > .jb-actions, .cm-lp-jbox .jb-row:focus-within > .jb-actions": { opacity: "1" },
  "@media (hover: none)": { ".cm-lp-jbox .jb-actions": { opacity: "1" } },
  ".cm-lp-jbox .jb-btn": { border: "1px solid var(--color-line-2)", borderRadius: "6px", padding: "0 0.6em", minHeight: "22px", fontFamily: "system-ui, 'Noto Sans JP', sans-serif", fontSize: "0.82em", lineHeight: "1.6", color: "var(--color-ink-2)", backgroundColor: "var(--color-panel)", cursor: "pointer" },
  ".cm-lp-jbox .jb-btn.is-done": { color: "var(--color-lime-ink)", backgroundColor: "var(--color-lime-soft)", borderColor: "var(--color-lime-line)" },
  ".cm-lp-jbox .jb-tree": { padding: "8px 10px", overflowX: "auto", lineHeight: "1.65" },
  ".cm-lp-jbox .jb-children": { marginLeft: "0.55em", paddingLeft: "1.1em", borderLeft: "1px solid var(--color-line)" },
  ".cm-lp-jbox .jb-row": { display: "flex", alignItems: "baseline", gap: "0.15em", minHeight: "1.65em" },
  ".cm-lp-jbox .jb-tail": { paddingLeft: "1.6em", color: "var(--color-mute)" },
  ".cm-lp-jbox .jb-toggle": { width: "1.4em", flex: "none", border: "0", background: "transparent", color: "var(--color-mute)", cursor: "pointer", padding: "0" },
  ".cm-lp-jbox .jb-toggle:disabled": { cursor: "default" },
  ".cm-lp-jbox .jb-node > .jb-row:not(:has(.jb-toggle))": { paddingLeft: "1.4em" },
  ".cm-lp-jbox .jb-key": { color: "var(--color-blue)" },
  ".cm-lp-jbox .jb-idx": { color: "var(--color-mute)" },
  ".cm-lp-jbox .jb-punct": { color: "var(--color-mute)" },
  ".cm-lp-jbox .jb-sum": { color: "var(--color-mute)", fontStyle: "italic", marginLeft: "0.3em" },
  ".cm-lp-jbox .jb-string": { color: "var(--color-lime-ink)", overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  ".cm-lp-jbox .jb-number": { color: "var(--color-orange-ink)" },
  ".cm-lp-jbox .jb-boolean": { color: "var(--color-orange)", fontWeight: "700" },
  ".cm-lp-jbox .jb-null": { color: "var(--color-mute)", fontStyle: "italic" },
  ".cm-lp-jbox .jb-raw": { margin: "0", padding: "8px 10px", overflowX: "auto", color: "var(--color-ink-2)", whiteSpace: "pre-wrap" },
  ".cm-lp-jbox-edit": { display: "block", width: "100%", minHeight: "32px", borderTop: "1px solid var(--color-line)", fontSize: "11.5px", color: "var(--color-mute)", background: "transparent" },
};
