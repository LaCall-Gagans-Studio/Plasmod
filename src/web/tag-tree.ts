// ネストしたタグのサジェスト（束に畳む）。区切りと絞り込みの一致は shared/tag-path.ts
import { TAG_SEP } from "../shared/tag-path";

export type TagRow =
  /** 選べるタグ。label は今の階層での見せ方（email/a@b なら、email の下では a@b） */
  | { kind: "tag"; tag: string; label: string; depth: number }
  /** 折りたたまれた束。押すと開閉する。count は、その下にあるタグの数 */
  | { kind: "group"; path: string; label: string; count: number; depth: number; open: boolean };

/**
 * サジェストの行を作る。
 * - 入力が空: 先頭の階層だけ（email/… は「email」の束に畳む）。開いた束の下に、その中身を出す
 * - 入力あり: 束は使わず、一致したタグを全部（email/ の下のものも）平らに出す
 * 選び済みのタグは出さない
 */
export function tagRows(all: string[], selected: string[], query: string, open: ReadonlySet<string>): TagRow[] {
  const cands = [...new Set(all)].filter((t) => !selected.includes(t));
  const q = query.trim().replace(/^#+/, "").toLowerCase();
  if (q) return cands.filter((t) => t.toLowerCase().includes(q)).map((t) => ({ kind: "tag", tag: t, label: t, depth: 0 }));

  const rows: TagRow[] = [];
  const walk = (prefix: string, depth: number) => {
    const under = prefix ? cands.filter((t) => t.startsWith(prefix + TAG_SEP)) : cands;
    const seen = new Set<string>();
    for (const t of under) {
      const rest = prefix ? t.slice(prefix.length + 1) : t;
      const head = rest.split(TAG_SEP)[0];
      if (!head || seen.has(head)) continue;
      seen.add(head);
      const path = prefix ? `${prefix}${TAG_SEP}${head}` : head;
      const kids = cands.filter((c) => c.startsWith(path + TAG_SEP));
      if (kids.length === 0) {
        rows.push({ kind: "tag", tag: path, label: head, depth });
        continue;
      }
      const isOpen = open.has(path);
      rows.push({ kind: "group", path, label: head, count: kids.length, depth, open: isOpen });
      if (!isOpen) continue;
      // 束の名前そのもの（email）もタグとして使われているなら、中の先頭に出す
      if (cands.includes(path)) rows.push({ kind: "tag", tag: path, label: head, depth: depth + 1 });
      walk(path, depth + 1);
    }
  };
  walk("", 0);
  return rows;
}
