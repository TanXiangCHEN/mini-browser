/**
 * 内置 AI 对话 · 斜杠命令（代码常量，零文件 IO、零脚本）
 *
 * 安全不变量：
 *   1. 命令表是冻结常量；不接受用户注入脚本、不接受文件里的命令定义。
 *   2. 只在整条输入以 / 开头且第一个空格前完全命中命令名时展开；
 *      未知 /xxx 原样发，避免误伤路径或普通文本。
 *   3. 展开只替换输入文本，不改工具表、不自动开工作模式、不绕过确认闸。
 *   4. 纯模块，可被 Node 直接自检。
 */
export const SLASH_COMMANDS = Object.freeze([
  Object.freeze({
    name: "/调研",
    hint: "列信息源、核对口径与交付结构，再按步骤执行",
    expanded: "请制定一份调研计划，列出信息源、核对口径和最终交付结构，然后按步骤执行。",
    workMode: false,
  }),
  Object.freeze({
    name: "/日报",
    hint: "把当日改动整理成日报",
    expanded: "把当前工作区今天相关的改动整理成一份日报，含结论、依据、待确认项。",
    workMode: false,
  }),
  Object.freeze({
    name: "/周报",
    hint: "把本周改动整理成周报",
    expanded: "把当前工作区本周相关改动整理成周报，分主题列结论与风险。",
    workMode: false,
  }),
  Object.freeze({
    name: "/总结本页",
    hint: "总结当前网页核心内容",
    expanded: "总结当前网页核心内容，分点列出要点。",
    workMode: false,
  }),
  Object.freeze({
    name: "/项目规则",
    hint: "列出当前项目规则与已启用技能",
    expanded: "列出当前工作区的项目规则与已启用技能，说明本轮会注入哪些。",
    workMode: false,
  }),
]);

/** 整条输入精确匹配命令名才展开；未知命令原样返回。 */
export function matchSlash(text) {
  const raw = String(text ?? "");
  if (!raw.startsWith("/")) return { ok: false, text: raw };
  const firstSpace = raw.search(/\s/);
  const token = firstSpace < 0 ? raw : raw.slice(0, firstSpace);
  const cmd = SLASH_COMMANDS.find((c) => c.name === token);
  if (!cmd) return { ok: false, text: raw };
  return { ok: true, command: cmd.name, expanded: cmd.expanded, workMode: cmd.workMode };
}

/** 给 UI 提示条：只给 name / hint，不给可执行内容以外的东西。 */
export function slashCatalog() {
  return SLASH_COMMANDS.map(({ name, hint }) => ({ name, hint }));
}
