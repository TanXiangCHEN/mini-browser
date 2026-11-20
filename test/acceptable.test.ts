import { describe, expect, it } from "vitest";
import {
  acceptableUrlsFor,
  buildSiblingGroups,
  type SiblingPage,
} from "../eval/acceptable";

/**
 * 标注歧义口径：
 * - 兄弟组只由语料结构（标题前后缀 / 相同）生成，与排序结果无关；
 * - 查询文本能同时命中组内 ≥2 页时才承认多答案；
 * - 查询自带后缀（如「讨论」）时仍只有唯一答案，不能滥用。
 */

const SHORT: SiblingPage = {
  url: "https://example.com/quantum",
  title: "量子计算",
};
const LONG: SiblingPage = {
  url: "https://example.com/quantum-discussion",
  title: "量子计算 · 讨论",
};
const OTHER: SiblingPage = {
  url: "https://example.com/rust",
  title: "Rust 所有权",
};

const groups = buildSiblingGroups([SHORT, LONG, OTHER]);

describe("兄弟组构建（只看语料结构）", () => {
  it("标题互为前后缀的页面归为一组", () => {
    expect(groups.get(SHORT.url)).toEqual([SHORT, LONG]);
    expect(groups.get(LONG.url)).toEqual([SHORT, LONG]);
  });

  it("无兄弟页的标题不进入索引", () => {
    expect(groups.has(OTHER.url)).toBe(false);
  });

  it("标题完全相同的镜像页也归为一组", () => {
    const mirror = { url: "https://mirror.example.com/quantum", title: "量子计算" };
    const map = buildSiblingGroups([SHORT, mirror]);
    expect(map.get(SHORT.url)).toEqual([SHORT, mirror]);
  });
});

describe("可接受答案集合", () => {
  it("查询文本无法区分时，组内两页都算对", () => {
    expect(acceptableUrlsFor("量子计算", SHORT.url, groups).sort()).toEqual(
      [SHORT.url, LONG.url].sort(),
    );
    // 期望页是长页时同样成立，不能只对短页放宽
    expect(acceptableUrlsFor("量子计算", LONG.url, groups).sort()).toEqual(
      [SHORT.url, LONG.url].sort(),
    );
  });

  it("查询自带「讨论」后缀时仍只有唯一答案", () => {
    expect(acceptableUrlsFor("量子计算 讨论", LONG.url, groups)).toEqual([
      LONG.url,
    ]);
  });

  it("查询文本只能命中期望页时，不额外放宽", () => {
    // 期望页是长页，查询是长标题的更长子串，短页命不中
    expect(acceptableUrlsFor("量子计算 · 讨论", LONG.url, groups)).toEqual([
      LONG.url,
    ]);
  });

  it("期望页不在兄弟组时，只有它自己", () => {
    expect(acceptableUrlsFor("Rust 所有权", OTHER.url, groups)).toEqual([
      OTHER.url,
    ]);
  });

  it("结果与「排序选中了谁」无关：函数只接收查询与期望 URL", () => {
    const first = acceptableUrlsFor("量子计算", SHORT.url, groups);
    const second = acceptableUrlsFor("量子计算", SHORT.url, groups);
    expect(first).toEqual(second);
    expect(first).toHaveLength(2);
  });
});
