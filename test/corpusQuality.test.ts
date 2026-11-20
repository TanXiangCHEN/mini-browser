import { describe, expect, it } from "vitest";
import { CORPUS_VERSION, archiveOf, buildCorpusPages } from "../eval/buildCorpus";
import { buildCorpusQueries, createCorpusMatcher } from "../eval/buildQueries";
import { measureCorpusQuality } from "../eval/corpusQuality";

/**
 * 语料自洽性契约（v3）。
 *
 * 目标不是「越难越好」，而是让还不会的能力显形，同时不制造标注歧义：
 * - 每条正向查询在镜像 + 归档折叠后只命中 1 页（probe 口径）；
 * - 标题全语料唯一，区分信息不能只靠末尾后缀；
 * - sameContent 组内同语言正文逐字一致；
 * - 镜像 / 归档只是别名或旧版本，不生成任何查询；
 * - 新变体（typo / natural / mixedLang / stale）如实存在，分数不在这里造假。
 */
const pages = buildCorpusPages();
const queries = buildCorpusQueries(pages);
const quality = measureCorpusQuality(pages, queries);
const mirrorPages = pages.filter((p) => p.kind === "mirror");
const archivePages = pages.filter((p) => p.kind === "archive");
const mirrorUrls = new Set(mirrorPages.map((p) => p.url));
const archiveUrls = new Set(archivePages.map((p) => p.url));
/** 标题可区分口径：排除镜像（镜像标题与规范页逐字相同） */
const distinguishable = pages.filter((p) => p.kind !== "mirror");
const probeOf = (q: (typeof queries)[number]): string => q.uniquenessProbe ?? q.query;

/** Damerau-Levenshtein（相邻换位算 1 次），只需要判断 ≤1 */
function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    if (diff.length === 2 && diff[1] === diff[0] + 1) {
      return a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
    }
    return false;
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i += 1;
      j += 1;
      continue;
    }
    if (skipped) return false;
    skipped = true;
    j += 1;
  }
  return true;
}

describe("语料版本与结构", () => {
  it("每一页都写入显式语料版本", () => {
    expect(CORPUS_VERSION).toMatch(/^corpus-v3/);
    expect(pages.every((p) => p.corpusVersion === CORPUS_VERSION)).toBe(true);
    expect(pages.length).toBe(600);
  });

  it("归档页 60 篇、镜像 12 篇，折叠后 528 个独立目标", () => {
    expect(archivePages.length).toBe(60);
    expect(mirrorPages.length).toBe(12);
    expect(quality.canonicalPages).toBe(528);
    expect(quality.archivePages).toBe(60);
    expect(quality.mirrorPages).toBe(12);
  });

  it("每个 sameContent 组内跨语言版本互声明 hreflang", () => {
    expect(quality.sameContent.crossLangGroups).toBeGreaterThan(0);
    expect(quality.sameContent.crossLangHreflangOk).toBe(
      quality.sameContent.crossLangGroups,
    );
  });
});

describe("标题唯一性", () => {
  it("镜像折叠后不存在完全相同的标题", () => {
    expect(quality.titleUniqueness.exactDuplicatePages).toBe(0);
    const titles = distinguishable.map((p) => p.title.trim().toLowerCase());
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("不存在互为前后缀的孪生标题组（含归档页）", () => {
    expect(quality.prefixTwinGroups).toBe(0);
  });

  it("区分信息靠前：最短唯一前缀中位数在合理量级", () => {
    expect(quality.titleUniqueness.median).toBeLessThanOrEqual(30);
    expect(quality.titleUniqueness.p90).toBeLessThanOrEqual(50);
  });

  it("镜像页标题与被镜像页逐字一致", () => {
    for (const mirror of mirrorPages) {
      const source = pages.find((p) => p.url === mirror.mirrorOf);
      expect(source).toBeDefined();
      expect(mirror.title).toBe(source!.title);
    }
  });

  it("归档页与现行页标题可区分且互不为前缀", () => {
    for (const archive of archivePages) {
      const current = pages.find((p) => p.url === archive.archivedFrom);
      expect(current, `归档「${archive.url}」找不到现行页`).toBeDefined();
      expect(archive.title).not.toBe(current!.title);
      expect(archive.title.startsWith(current!.title)).toBe(false);
      expect(current!.title.startsWith(archive.title)).toBe(false);
      expect(Date.parse(archive.updatedAt)).toBeLessThan(
        Date.parse(current!.updatedAt),
      );
    }
  });
});

describe("sameContent 组内正文一致性", () => {
  it("同语言正文完全一致（比例 100%）", () => {
    expect(quality.sameContent.sameLangGroups).toBeGreaterThan(0);
    expect(quality.sameContent.consistentGroups).toBe(
      quality.sameContent.sameLangGroups,
    );
    expect(quality.sameContent.consistentRatio).toBe(1);
  });

  it("镜像页正文与被镜像页逐字一致", () => {
    for (const mirror of mirrorPages) {
      const source = pages.find((p) => p.url === mirror.mirrorOf)!;
      expect(mirror.body).toBe(source.body);
    }
  });

  it("不同页面的正文不重复（差异来自主题词组合，不是魔数标记）", () => {
    const bodies = distinguishable.map((p) => p.body);
    expect(new Set(bodies).size).toBe(bodies.length);
  });
});

describe("镜像 / 归档不是独立检索目标", () => {
  it("没有任何查询以镜像页或归档页为期望答案", () => {
    expect(mirrorUrls.size).toBeGreaterThan(0);
    expect(archiveUrls.size).toBe(60);
    for (const query of queries) {
      if (query.expectedUrl === null) continue;
      expect(mirrorUrls.has(query.expectedUrl)).toBe(false);
      expect(archiveUrls.has(query.expectedUrl)).toBe(false);
    }
  });

  it("镜像页的正文都能在规范页上找回（别名折叠不丢正文）", () => {
    const matcher = createCorpusMatcher(pages);
    for (const mirror of mirrorPages) {
      const source = pages.find((p) => p.url === mirror.mirrorOf)!;
      expect(matcher.canonical.some((p) => p.url === source.url)).toBe(true);
    }
  });

  it("归档页折叠后不参与唯一性判定，但仍留在语料里参与竞争", () => {
    const matcher = createCorpusMatcher(pages);
    expect(matcher.canonical.some((p) => p.kind === "archive")).toBe(false);
    expect(pages.some((p) => p.kind === "archive")).toBe(true);
  });
});

describe("查询答案唯一（probe 口径）", () => {
  it("每条正向查询只命中 1 页，且命中的就是期望页", () => {
    const matcher = createCorpusMatcher(pages);
    const positives = queries.filter((q) => q.expectedUrl !== null);
    expect(positives.length).toBe(1280);
    for (const query of positives) {
      const urls = matcher.hitUrls(probeOf(query));
      expect(urls.length, `查询「${probeOf(query)}」命中 ${urls.length} 页`).toBe(1);
      expect(urls[0]).toBe(query.expectedUrl);
      expect(query.candidateCount).toBe(1);
    }
    expect(quality.queryCandidates.one).toBe(quality.queryCandidates.positives);
    expect(quality.queryCandidates.more).toBe(0);
    expect(quality.queryCandidates.zero).toBe(0);
    expect(quality.queryCandidates.wrongPage).toBe(0);
  });

  it("acceptableApplied = 0（没有靠兜底集合制造唯一答案）", () => {
    expect(quality.acceptableApplied).toBe(0);
  });

  it("负例共 150 条且语料里确实不存在", () => {
    const matcher = createCorpusMatcher(pages);
    const negatives = queries.filter((q) => q.expectedUrl === null);
    expect(negatives.length).toBe(150);
    for (const query of negatives) {
      expect(matcher.countHits(query.query), `负例「${query.query}」意外命中`).toBe(0);
    }
  });
});

describe("已饱和变体：回归哨兵", () => {
  const expected: Record<string, number> = {
    titlePrefix: 150,
    titleSubstr: 150,
    urlPrefix: 100,
    fullwidth: 90,
    mixedCase: 90,
    pinyinInitials: 80,
    pinyinFull: 70,
  };

  it("条数与 v2 完全相同（构造未变）", () => {
    for (const [variant, count] of Object.entries(expected)) {
      expect(queries.filter((q) => q.variant === variant).length, variant).toBe(count);
    }
  });

  it("每条仍唯一命中期望页（基础形态可能需要延长，但答案仍唯一）", () => {
    const matcher = createCorpusMatcher(pages);
    for (const variant of Object.keys(expected)) {
      for (const query of queries.filter((q) => q.variant === variant)) {
        expect(query.candidateCount, `${variant}「${query.query}」`).toBe(1);
        expect(matcher.hitUrls(query.query)[0]).toBe(query.expectedUrl);
      }
    }
  });
});

describe("v3 新变体", () => {
  it("四类新变体条数达标", () => {
    const count = (variant: string): number =>
      queries.filter((q) => q.variant === variant).length;
    expect(count("typoFuzzy")).toBe(80);
    expect(count("naturalQuery")).toBe(80);
    expect(count("mixedLang")).toBe(60);
    expect(count("stale")).toBe(60);
  });

  it("typoFuzzy：query 与纠正前原文只差一次换位/漏字", () => {
    for (const query of queries.filter((q) => q.variant === "typoFuzzy")) {
      expect(query.uniquenessProbe).toBeDefined();
      expect(query.query).not.toBe(query.uniquenessProbe);
      expect(
        editDistanceAtMostOne(query.query, query.uniquenessProbe!),
        `「${query.query}」vs「${query.uniquenessProbe}」`,
      ).toBe(true);
    }
  });

  it("naturalQuery / mixedLang：probe 是查询里的唯一锚点", () => {
    for (const variant of ["naturalQuery", "mixedLang"]) {
      for (const query of queries.filter((q) => q.variant === variant)) {
        expect(query.uniquenessProbe).toBeDefined();
        expect(query.query.includes(query.uniquenessProbe!)).toBe(true);
      }
    }
  });

  it("crossBlock：两个词相隔至少 2 个块，字面通道必然打不中", () => {
    const group = queries.filter((q) => q.variant === "crossBlock");
    expect(group.length).toBe(120);
    for (const query of group) {
      expect(query.blockGap ?? 0).toBeGreaterThanOrEqual(2);
      expect(query.literalUnreachable).toBe(true);
    }
    expect(quality.extraChars.crossBlock.n).toBe(120);
  });

  it("stale：期望页是新页，且语料里确有对应的旧版归档", () => {
    const group = queries.filter((q) => q.variant === "stale");
    expect(group.length).toBe(60);
    for (const query of group) {
      const current = pages.find((p) => p.url === query.expectedUrl)!;
      expect(current.kind).toBe("primary");
      expect(archiveOf(pages, current)).not.toBeNull();
      expect(query.query).toBe(probeOf(query));
    }
  });

  it("标题类变体为唯一性延长过字符的情况可度量", () => {
    for (const variant of ["titlePrefix", "titleSubstr"]) {
      const group = queries.filter((q) => q.variant === variant);
      expect(group.length).toBeGreaterThan(100);
      expect(group.every((q) => (q.extraChars ?? 0) >= 0)).toBe(true);
      expect(quality.extraChars[variant].n).toBe(group.length);
    }
  });
});
