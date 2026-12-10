/**
 * C4 · 规则文件共用读写（零 Electron 依赖）
 *
 * 把 C3 里散在 manager/wire 的 loadRules / persistRules 收敛成一处：
 * AI 工作模式与 AI 项目群的蒸馏、面板编辑、驳回回写都走同一份白名单格式，
 * 避免两处各写一套导致规则漂移。路径由调用方注入，渲染层无法指定文件位置。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mergeRules, parseRulesJson, toRulesJson } from "./style-rules.mjs";

export function createRuleStore({ file, fs = null } = {}) {
  if (!file) throw new Error("creed/rule-store: 缺少 rules.json 路径");
  const fsm = fs || { mkdirSync, readFileSync, writeFileSync };
  return {
    file,
    /** 坏 JSON / 读失败一律按空规则处理，不让脏数据进提示词。 */
    load() {
      try {
        return parseRulesJson(fsm.readFileSync(file, "utf8"));
      } catch {
        return [];
      }
    },
    /** 统一归一化、去重、上限后写盘；返回实际落盘的规则数组。 */
    persist(rules) {
      const merged = mergeRules(rules);
      fsm.mkdirSync(dirname(file), { recursive: true });
      fsm.writeFileSync(file, toRulesJson(merged), "utf8");
      return merged;
    },
  };
}
