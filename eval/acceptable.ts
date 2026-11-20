/**
 * 评估集的「可接受答案集合」。
 *
 * 语料里存在大量 X / X · 讨论 这类兄弟页：标题互为前后缀，查询文本无法区分，
 * 但评估查询只钦定其中一个 URL。若按唯一答案判定，排序只要在两者间摇摆就会被记成
 * 错误，得到的收益/损失其实是抽签运气。
 *
 * 这里的口径只依赖语料结构（标题前后缀关系），不看排序结果：
 * 1. 标题互为前后缀 / 完全相同的页面归为同一兄弟组；
 * 2. 只有查询文本同时能命中组内 ≥2 页时，这些页才都算对；
 * 3. 若查询本身带了后缀（如「讨论」），组内只有长页能命中，仍只认唯一答案。
 */
import { canonicalUrl, titleCoverage } from "../src/recall";

export interface SiblingPage {
  url: string;
  title: string;
}

function keyOf(url: string): string {
  return canonicalUrl(url) || url;
}

/**
 * 构建兄弟组索引：URL -> 该 URL 所在组的全部成员（组内 <2 页的不收录）。
 * 成员判定：标题（去空白、小写）完全相同，或一方是另一方的前缀。
 */
export function buildSiblingGroups(
  pages: readonly SiblingPage[],
): Map<string, SiblingPage[]> {
  const n = pages.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const titles = pages.map((p) => p.title.trim().toLowerCase());
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const a = titles[i];
      const b = titles[j];
      if (a === "" || b === "") continue;
      if (a === b || a.startsWith(b) || b.startsWith(a)) {
        const ra = find(i);
        const rb = find(j);
        if (ra !== rb) parent[rb] = ra;
      }
    }
  }
  const buckets = new Map<number, SiblingPage[]>();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    const list = buckets.get(root);
    if (list) list.push(pages[i]);
    else buckets.set(root, [pages[i]]);
  }
  const out = new Map<string, SiblingPage[]>();
  for (const group of buckets.values()) {
    if (group.length < 2) continue;
    for (const page of group) out.set(keyOf(page.url), group);
  }
  return out;
}

/**
 * 该查询的可接受答案集合（始终包含期望 URL 本身）。
 *
 * - 期望页不在兄弟组 → 只有它自己；
 * - 组内 ≥2 页的标题都能被查询文本命中 → 这些页全部可接受；
 * - 只有期望页能命中（典型是查询里带了「讨论」这类后缀）→ 仍只认期望页。
 *
 * 「能否命中」用与排序同源的覆盖度判定（整串包含，或全部查询词都出现），
 * 只使用查询文本与标题，不使用任何排序/召回结果。
 */
export function acceptableUrlsFor(
  query: string,
  expectedUrl: string,
  groups: Map<string, SiblingPage[]>,
): string[] {
  const key = keyOf(expectedUrl);
  const group = groups.get(key);
  if (!group) return [expectedUrl];
  const matched = group.filter((p) => titleCoverage(query, p.title) >= 0);
  const expectedMatched = matched.some((p) => keyOf(p.url) === key);
  if (!expectedMatched || matched.length < 2) return [expectedUrl];
  return matched.map((p) => p.url);
}
