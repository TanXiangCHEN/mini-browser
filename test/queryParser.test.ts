import { describe, expect, it } from "vitest";
import {
  classifyForms,
  isIPv4,
  isIPv6Literal,
  isMathExpression,
  isPlausibleHostName,
  parseHost,
  publicSuffixLen,
  toAsciiHost,
  type ParseConfig,
  type Signals,
} from "../src/queryParser";

const cfg: ParseConfig = {
  enableCalculator: true,
  intranetNames: new Set(["wiki", "jira", "jenkins"]),
  brandSet: new Set(["zhihu", "bilibili", "taobao"]),
};

const sig = (q: string, c: ParseConfig = cfg): Signals => classifyForms(q, c);

describe("协议组", () => {
  it.each([
    "https://example.com",
    "HTTPS://EXAMPLE.COM/A",
    "http://a.com/p?q=1#f",
    "about:blank",
    "chrome://settings",
    "file:///C:/tmp/a.html",
    "view-source:https://a.com",
    "mailto:a@b.com",
  ])("%s => hasScheme", (q) => {
    const s = sig(q);
    expect(s.hasScheme).toBe(true);
    expect(s.hostAscii).toBeNull();
    expect(s.isDomainLike).toBe(false);
    expect(s.isMath).toBe(false);
    expect(s.dangerous).toBe(false);
  });

  it("mailto:a@b.com 有协议时不算 email-like", () => {
    expect(sig("mailto:a@b.com").isEmailLike).toBe(false);
  });

  it("javascript:alert(1) 是显式协议且标记 dangerous", () => {
    const s = sig("javascript:alert(1)");
    expect(s.hasScheme).toBe(true);
    expect(s.dangerous).toBe(true);
    // 命中协议后直接返回，不落入域名/算式判定
    expect(s.hostAscii).toBeNull();
    expect(s.isDomainLike).toBe(false);
    expect(s.isMath).toBe(false);
  });

  it("data:/blob: 既算显式协议也 dangerous", () => {
    for (const q of ["data:text/html,hi", "blob:https://a.com/xxx"]) {
      const s = sig(q);
      expect(s.hasScheme).toBe(true);
      expect(s.dangerous).toBe(true);
    }
  });

  it("Windows 盘符不是协议", () => {
    const s1 = sig("C:\\Users\\x");
    expect(s1.hasScheme).toBe(false);
    expect(s1.isDomainLike).toBe(false);
    expect(s1.dangerous).toBe(false);

    const s2 = sig("c:/tmp");
    expect(s2.hasScheme).toBe(false);
    expect(s2.isDomainLike).toBe(false);
  });
});

describe("域名组", () => {
  it("完整域名 github.com", () => {
    const s = sig("github.com");
    expect(s.hostAscii).toBe("github.com");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(true);
    expect(s.isIPv4).toBe(false);
    expect(s.isIPv6).toBe(false);
    expect(s.isLocalhost).toBe(false);
    expect(s.trailingDot).toBe(false);
    expect(s.isBrandOnly).toBe(false);
    expect(s.isEmailLike).toBe(false);
  });

  it("带 path 的 github.com/a/b", () => {
    const s = sig("github.com/a/b");
    expect(s.hostAscii).toBe("github.com");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(true);
  });

  it("userinfo 剥离：user:pass@host.com", () => {
    const s = sig("user:pass@host.com");
    expect(s.hostAscii).toBe("host.com");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(true);
    // 按给定 email 正则（[^\s@]+@[^\s@]+\.[^\s@]+），user:pass@host.com 也匹配，
    // 因此 isEmailLike 为 true —— 这是规则字面结果，见总结中的说明。
    expect(s.isEmailLike).toBe(true);
  });

  it("端口剥离：host.com:8443", () => {
    const s = sig("host.com:8443");
    expect(s.hostAscii).toBe("host.com");
    expect(s.isDomainLike).toBe(true);
  });

  it("未知 TLD：example.unknowntld", () => {
    const s = sig("example.unknowntld");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(false);
  });

  it("多段公共后缀：sub.domain.co.uk", () => {
    const s = sig("sub.domain.co.uk");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(true);
  });

  it("未知后缀 a.b.corp", () => {
    const s = sig("a.b.corp");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(false);
  });

  it("尾点 a.com. 仍为域名", () => {
    const s = sig("a.com.");
    expect(s.hostAscii).toBe("a.com");
    expect(s.isDomainLike).toBe(true);
    expect(s.trailingDot).toBe(true);
    expect(s.tldKnown).toBe(true);
  });

  it("空 label 非法：a..com", () => {
    const s = sig("a..com");
    expect(s.isDomainLike).toBe(false);
    expect(s.tldKnown).toBe(false);
  });

  it("标签首尾连字符非法", () => {
    expect(sig("-a.com").isDomainLike).toBe(false);
    expect(sig("a-.com").isDomainLike).toBe(false);
  });

  it("IDN：例子.测试 转 punycode 后为域名", () => {
    const s = sig("例子.测试");
    expect(s.hostAscii).toBe("xn--fsqu00a.xn--0zwm56d");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(true);
  });

  it("已是 punycode：xn--fiqs8s.cn", () => {
    const s = sig("xn--fiqs8s.cn");
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(true);
  });

  it("999.1.1.1 不是 IPv4 也不是域名", () => {
    const s = sig("999.1.1.1");
    expect(s.isIPv4).toBe(false);
    expect(s.isDomainLike).toBe(false);
    expect(s.tldKnown).toBe(false);
  });

  it("127.0.0.1 是 IPv4 且 domainLike", () => {
    const s = sig("127.0.0.1");
    expect(s.isIPv4).toBe(true);
    expect(s.isDomainLike).toBe(true);
    expect(s.hostAscii).toBe("127.0.0.1");
  });

  it("[::1] 是 IPv6 且 domainLike", () => {
    const s = sig("[::1]");
    expect(s.isIPv6).toBe(true);
    expect(s.isIPv4).toBe(false);
    expect(s.isDomainLike).toBe(true);
    expect(s.hostAscii).toBe("[::1]");
  });

  it("localhost", () => {
    const s = sig("localhost");
    expect(s.isLocalhost).toBe(true);
    expect(s.isDomainLike).toBe(true);
    expect(s.hostAscii).toBe("localhost");
  });

  it("localhost:3000", () => {
    const s = sig("localhost:3000");
    expect(s.isLocalhost).toBe(true);
    expect(s.isDomainLike).toBe(true);
    expect(s.hostAscii).toBe("localhost");
  });

  it("app.localhost 识别为 localhost", () => {
    const s = sig("app.localhost");
    expect(s.hostAscii).toBe("app.localhost");
    expect(s.isLocalhost).toBe(true);
    expect(s.isDomainLike).toBe(true);
    expect(s.tldKnown).toBe(false);
  });

  it("1.1 不是域名", () => {
    const s = sig("1.1");
    expect(s.isIPv4).toBe(false);
    expect(s.isDomainLike).toBe(false);
  });

  it("user@host.com 是 email-like，同时 host 可解析", () => {
    const s = sig("user@host.com");
    expect(s.isEmailLike).toBe(true);
    expect(s.hostAscii).toBe("host.com");
    expect(s.isDomainLike).toBe(true);
  });
});

describe("单词组", () => {
  it("zhihu 命中 brand", () => {
    const s = sig("zhihu");
    expect(s.isBrandOnly).toBe(true);
    expect(s.isDomainLike).toBe(false);
    expect(s.tldKnown).toBe(false);
  });

  it("githu 全否", () => {
    const s = sig("githu");
    expect(s.isBrandOnly).toBe(false);
    expect(s.isDomainLike).toBe(false);
    expect(s.isEmailLike).toBe(false);
    expect(s.hasSpace).toBe(false);
  });

  it("intranet 不在 intranetNames 时不是域名", () => {
    expect(sig("intranet").isDomainLike).toBe(false);
  });

  it("intranetNames 命中的单词算域名", () => {
    const s = sig("wiki");
    expect(s.isDomainLike).toBe(true);
    expect(s.isBrandOnly).toBe(false);
  });

  it("hello / npm 全否", () => {
    for (const q of ["hello", "npm"]) {
      const s = sig(q);
      expect(s.isDomainLike).toBe(false);
      expect(s.isBrandOnly).toBe(false);
      expect(s.isMath).toBe(false);
    }
  });
});

describe("空格组", () => {
  it("hello world", () => {
    const s = sig("hello world");
    expect(s.hasSpace).toBe(true);
    expect(s.isDomainLike).toBe(false);
    expect(s.isMath).toBe(false);
  });

  it("github.com foo：有空格即不做域名判定", () => {
    const s = sig("github.com foo");
    expect(s.hasSpace).toBe(true);
    expect(s.isDomainLike).toBe(false);
    expect(s.tldKnown).toBe(false);
    expect(s.hostAscii).toBeNull();
  });

  it("C:\\Program Files\\a.exe", () => {
    const s = sig("C:\\Program Files\\a.exe");
    expect(s.hasSpace).toBe(true);
    expect(s.hasScheme).toBe(false);
    expect(s.isDomainLike).toBe(false);
  });

  it("a b", () => {
    const s = sig("a b");
    expect(s.hasSpace).toBe(true);
    expect(s.isDomainLike).toBe(false);
  });
});

describe("算式组", () => {
  it("1+1 / 2^10 是算式", () => {
    expect(sig("1+1").isMath).toBe(true);
    expect(sig("2^10").isMath).toBe(true);
  });

  it("货币换算 100 usd to cny 视为算式", () => {
    expect(sig("100 usd to cny").isMath).toBe(true);
  });

  it("3:30pm 不是算式", () => {
    expect(sig("3:30pm").isMath).toBe(false);
  });

  it("1.1 不是算式", () => {
    expect(sig("1.1").isMath).toBe(false);
  });

  it("enableCalculator=false 时不做算式判定", () => {
    const off: ParseConfig = { ...cfg, enableCalculator: false };
    expect(classifyForms("1+1", off).isMath).toBe(false);
    expect(classifyForms("100 usd to cny", off).isMath).toBe(false);
  });
});

describe("异常组", () => {
  it("纯 emoji 不抛异常且不是域名", () => {
    const s = sig("🚀🔥");
    expect(s.isDomainLike).toBe(false);
    expect(s.tldKnown).toBe(false);
    expect(s.isVeryLong).toBe(false);
  });

  it("阿拉伯语不抛异常且单 label 不是域名", () => {
    const s = sig("مرحبا");
    expect(s.isDomainLike).toBe(false);
    expect(s.tldKnown).toBe(false);
  });

  it("200 字中文：按 length > 200 规则 isVeryLong 为 false", () => {
    // 冲突说明：用例描述写「200 字中文（isVeryLong true）」，但规则明确是
    // 「长度 > 200」，长度恰为 200 时应为 false。这里按规则断言 false，
    // 并在下一个用例补充 201 字为 true。
    expect(sig("中".repeat(200)).isVeryLong).toBe(false);
  });

  it("201 字中文：isVeryLong 为 true", () => {
    expect(sig("中".repeat(201)).isVeryLong).toBe(true);
  });

  it("含 \\u200b", () => {
    const s = sig("ab\u200bcd");
    expect(s.isDomainLike).toBe(false);
  });

  it("含 \\n / \\t 视为空格", () => {
    expect(sig("hello\nworld").hasSpace).toBe(true);
    expect(sig("a\tb").hasSpace).toBe(true);
  });

  it("含 \\u0000", () => {
    const s = sig("a\u0000b");
    expect(s.isDomainLike).toBe(false);
    expect(s.isMath).toBe(false);
  });
});

describe("辅助函数", () => {
  it("isIPv4", () => {
    expect(isIPv4("127.0.0.1")).toBe(true);
    expect(isIPv4("255.255.255.255")).toBe(true);
    expect(isIPv4("0.0.0.0")).toBe(true);
    expect(isIPv4("01.2.3.4")).toBe(false);
    expect(isIPv4("256.1.1.1")).toBe(false);
    expect(isIPv4("1.2.3")).toBe(false);
    expect(isIPv4("1.2.3.4.5")).toBe(false);
  });

  it("isIPv6Literal", () => {
    expect(isIPv6Literal("[::1]")).toBe(true);
    expect(isIPv6Literal("[2001:db8::1]")).toBe(true);
    expect(isIPv6Literal("[:::]")).toBe(false);
    expect(isIPv6Literal("::1")).toBe(false);
    expect(isIPv6Literal("[127.0.0.1]")).toBe(false);
  });

  it("toAsciiHost 快路径与 punycode", () => {
    expect(toAsciiHost("EXAMPLE.COM")).toBe("example.com");
    expect(toAsciiHost("例子.测试")).toBe("xn--fsqu00a.xn--0zwm56d");
    expect(toAsciiHost("")).toBeNull();
  });

  it("isPlausibleHostName", () => {
    expect(isPlausibleHostName("a.com")).toBe(true);
    expect(isPlausibleHostName("999.1.1.1")).toBe(false);
    expect(isPlausibleHostName("-a.com")).toBe(false);
    expect(isPlausibleHostName("a-.com")).toBe(false);
    expect(isPlausibleHostName("a..com")).toBe(false);
    expect(isPlausibleHostName(`${"a".repeat(64)}.com`)).toBe(false);
    expect(isPlausibleHostName("a")).toBe(true);
  });

  it("publicSuffixLen", () => {
    expect(publicSuffixLen("example.unknowntld")).toBe(0);
    expect(publicSuffixLen("a.com")).toBe(1);
    expect(publicSuffixLen("sub.domain.co.uk")).toBe(2);
    expect(publicSuffixLen("a.b.ck")).toBe(2);
    expect(publicSuffixLen("www.ck")).toBe(1);
    expect(publicSuffixLen("x.kawasaki.jp")).toBe(3);
    expect(publicSuffixLen("x.github.io")).toBe(2);
  });

  it("parseHost 解析顺序", () => {
    expect(parseHost("user:pass@host.com:8443/a").host).toBe("host.com");
    expect(parseHost("a.com.").trailingDot).toBe(true);
    expect(parseHost("a.com.").host).toBe("a.com");
    expect(parseHost("[::1]").isIPv6Literal).toBe(true);
    expect(parseHost("").host).toBeNull();
  });

  it("isMathExpression", () => {
    expect(isMathExpression("1+1")).toBe(true);
    expect(isMathExpression("(1+2)*3")).toBe(true);
    expect(isMathExpression("2^10")).toBe(true);
    expect(isMathExpression("100 usd to cny")).toBe(true);
    expect(isMathExpression("3:30pm")).toBe(false);
    expect(isMathExpression("1.1")).toBe(false);
    expect(isMathExpression("hello")).toBe(false);
  });
});

describe("不变量", () => {
  const corpus: string[] = [
    "https://example.com",
    "HTTPS://EXAMPLE.COM/A",
    "http://a.com/p?q=1#f",
    "about:blank",
    "chrome://settings",
    "view-source:https://a.com",
    "mailto:a@b.com",
    "javascript:alert(1)",
    "C:\\Users\\x",
    "c:/tmp",
    "github.com",
    "github.com/a/b",
    "user:pass@host.com",
    "host.com:8443",
    "example.unknowntld",
    "sub.domain.co.uk",
    "a.b.corp",
    "a.com.",
    "a..com",
    "-a.com",
    "a-.com",
    "例子.测试",
    "xn--fiqs8s.cn",
    "999.1.1.1",
    "127.0.0.1",
    "[::1]",
    "localhost",
    "localhost:3000",
    "app.localhost",
    "1.1",
    "user@host.com",
    "zhihu",
    "githu",
    "intranet",
    "hello",
    "npm",
    "hello world",
    "github.com foo",
    "C:\\Program Files\\a.exe",
    "a b",
    "1+1",
    "2^10",
    "100 usd to cny",
    "3:30pm",
    "🚀🔥",
    "مرحبا",
    "ab\u200bcd",
    "hello\nworld",
    "a\u0000b",
  ];

  it("同输入两次结果深度相等", () => {
    for (const q of corpus) {
      expect(sig(q)).toEqual(sig(q));
    }
  });

  it("tldKnown ⇒ isDomainLike", () => {
    for (const q of corpus) {
      const s = sig(q);
      if (s.tldKnown) expect(s.isDomainLike).toBe(true);
    }
  });

  it("isIPv4/isIPv6/isLocalhost ⇒ isDomainLike", () => {
    for (const q of corpus) {
      const s = sig(q);
      if (s.isIPv4) expect(s.isDomainLike).toBe(true);
      if (s.isIPv6) expect(s.isDomainLike).toBe(true);
      if (s.isLocalhost) expect(s.isDomainLike).toBe(true);
    }
  });

  it("isDomainLike ⇒ 不含空白字符", () => {
    for (const q of corpus) {
      const s = sig(q);
      if (s.isDomainLike) expect(/\s/.test(q)).toBe(false);
    }
  });

  it("随机字符串不抛异常且保持不变量", () => {
    const alphabet =
      "abcXYZ019.-_/@:#?[]%+^ 中例测．…\u200b\u0000\n\t🚀";
    const rnd = (n: number): string => {
      let out = "";
      for (let i = 0; i < n; i += 1) {
        out += alphabet[Math.floor(Math.random() * alphabet.length)];
      }
      return out;
    };
    for (let i = 0; i < 400; i += 1) {
      const q = rnd(Math.floor(Math.random() * 40));
      expect(() => classifyForms(q, cfg)).not.toThrow();
      const s = classifyForms(q, cfg);
      if (s.tldKnown) expect(s.isDomainLike).toBe(true);
      if (s.isDomainLike) expect(/\s/.test(q)).toBe(false);
    }
  });
});
