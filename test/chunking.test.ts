import { describe, expect, it } from "vitest";
import { chunkBody } from "../src/recall/chunking";

function assertSlices(body: string, chunks: ReturnType<typeof chunkBody>): void {
  for (const chunk of chunks) {
    expect(body.slice(chunk.start, chunk.end)).toBe(chunk.text);
    expect(chunk.text.length).toBeGreaterThan(0);
    expect(chunk.end).toBeGreaterThan(chunk.start);
  }
  for (let i = 1; i < chunks.length; i += 1) {
    // 块间不重叠，且块间空隙只允许是空白字符
    expect(chunks[i].start).toBeGreaterThanOrEqual(chunks[i - 1].end);
    expect(chunks[i].start).toBeGreaterThan(chunks[i - 1].start);
    const gap = body.slice(chunks[i - 1].end, chunks[i].start);
    expect(gap.trim()).toBe("");
  }
}

const sentence = (i: number): string => `第${i}句用来验证分块长度与偏移是否正确。`;

describe("正文分块", () => {
  it("无标题时按段落合并，块长落在 200–300 字", () => {
    const body = Array.from({ length: 24 }, (_, i) => sentence(i)).join("");
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(300);
    }
    // 除最后一块外，其余块都应达到目标下限
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.text.length).toBeGreaterThanOrEqual(200);
    }
  });

  it("标题行强制开启新块，且标题本身保留在块内", () => {
    const p1 = Array.from({ length: 10 }, (_, i) => sentence(i)).join("");
    const p2 = Array.from({ length: 10 }, (_, i) => sentence(i + 10)).join("");
    const heading1 = "# 第一章";
    const heading2 = "## 第二章";
    const body = `${heading1}\n\n${p1}\n\n${heading2}\n\n${p2}`;
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const startOf = (text: string): number => body.indexOf(text);
    for (const heading of [heading1, heading2]) {
      const offset = startOf(heading);
      expect(chunks.some((c) => c.start === offset)).toBe(true);
      expect(chunks.some((c) => c.text.startsWith(heading))).toBe(true);
    }
  });

  it("超长无标点段落按 300 字硬切，且不重叠", () => {
    const body = "甲".repeat(900);
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    expect(chunks.map((c) => c.text.length)).toEqual([300, 300, 300]);
    expect(chunks.map((c) => c.start)).toEqual([0, 300, 600]);
  });

  it("超长段落优先按句末标点切分，右引号跟随前一句", () => {
    const long = `${"乙".repeat(288)}。”` + `第${0}句补充说明。`.repeat(6);
    const body = long;
    const chunks = chunkBody(body, { min: 200, max: 300 });

    assertSlices(body, chunks);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(300);
    }
    expect(chunks[0].text).toContain("。”");
  });

  it("空正文 / 纯空白正文返回空数组", () => {
    expect(chunkBody("")).toEqual([]);
    expect(chunkBody("   \n\t\u3000 ")).toEqual([]);
  });
});
