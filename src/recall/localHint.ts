import type { LocalHintPort } from "../queryParser";

/** 同步前缀查询源的最小面：热表与 Trie 各实现一份 */
export interface LocalPrefixSource {
  prefixHit(text: string): { exact: boolean; prefixLen: number } | null;
}

export interface LocalIndex {
  hot?: LocalPrefixSource;
  trie?: LocalPrefixSource;
}

/** 两个字符串的最长公共前缀长度（按 UTF-16 码元） */
export function commonPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i += 1;
  return i;
}

/** url 的比对键：去协议、去尾部斜杠、小写 */
export function urlKeyOf(url: string): string {
  return String(url ?? "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * 把热表 + Trie 的同步前缀查询合成 parser 的 LocalHintPort。
 * 查不到、输入非法、内部异常一律返回 null，绝不让 parser 挂掉。
 */
export function createLocalHint(index: LocalIndex): LocalHintPort {
  return {
    prefixHit(text: string): { exact: boolean; prefixLen: number } | null {
      try {
        if (!index || typeof text !== "string") return null;
        const q = text.trim();
        if (q === "") return null;

        let exact = false;
        let prefixLen = 0;

        for (const source of [index.hot, index.trie]) {
          if (!source || typeof source.prefixHit !== "function") continue;
          const hit = source.prefixHit(q);
          if (!hit) continue;
          if (hit.exact) exact = true;
          if (hit.prefixLen > prefixLen) prefixLen = hit.prefixLen;
        }

        if (prefixLen === 0 && !exact) return null;
        return { exact, prefixLen };
      } catch {
        return null;
      }
    },
  };
}
