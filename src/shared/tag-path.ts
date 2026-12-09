// ネストしたタグ（email/tohma.a.hello.jp@gmail.com のように「/」で区切る）。
// 保存の形は今のまま（1つの文字列）。「/」を階層の区切りとして読むのは、サジェストと絞り込みだけ。

export const TAG_SEP = "/";

/** 絞り込みの一致: 同じタグ、または、その下（email を選ぶと email/… も入る） */
export function tagMatches(tag: string, filter: string): boolean {
  return tag === filter || tag.startsWith(filter + TAG_SEP);
}
