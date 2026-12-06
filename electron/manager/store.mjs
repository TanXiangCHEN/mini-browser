/**
 * AI 项目群 · 自动化任务管理的运行态存储（M1：内存实现）
 *
 * M1 刻意只用内存：状态机与倒计时可以用假 clock 完整验收，不引入 SQLite /
 * 文件系统。M5 做报告落盘时再补 SQLite 版，接口保持一致即可替换。
 *
 * 所有读方法返回深拷贝，防止调用方绕过状态机直接改内部。
 */

function clone(value) {
  return value === undefined || value === null ? value : JSON.parse(JSON.stringify(value));
}

/**
 * @returns {{
 *   createRun(run:object):object,
 *   getRun(runId:string):object|null,
 *   updateRun(runId:string, patch:object):object|null,
 *   listRuns():object[],
 *   saveTasks(runId:string, tasks:object[]):object[],
 *   getTasks(runId:string):object[],
 *   appendAudit(runId:string, entry:object):object,
 *   auditFor(runId:string):object[],
 *   clear():void
 * }}
 */
export function createMemoryStore() {
  const runs = new Map();
  const tasks = new Map();
  const audit = new Map();

  return {
    createRun(run) {
      const saved = clone(run);
      runs.set(saved.runId, saved);
      tasks.set(saved.runId, []);
      audit.set(saved.runId, []);
      return clone(saved);
    },
    getRun(runId) {
      const found = runs.get(String(runId));
      return found ? clone(found) : null;
    },
    updateRun(runId, patch) {
      const found = runs.get(String(runId));
      if (!found) return null;
      Object.assign(found, clone(patch));
      return clone(found);
    },
    listRuns() {
      return [...runs.values()].map(clone);
    },
    saveTasks(runId, list) {
      const saved = (Array.isArray(list) ? list : []).map(clone);
      tasks.set(String(runId), saved);
      return clone(saved);
    },
    getTasks(runId) {
      return clone(tasks.get(String(runId)) || []);
    },
    appendAudit(runId, entry) {
      const list = audit.get(String(runId)) || [];
      const saved = clone({ at: 0, ...entry });
      list.push(saved);
      audit.set(String(runId), list);
      return clone(saved);
    },
    auditFor(runId) {
      return clone(audit.get(String(runId)) || []);
    },
    clear() {
      runs.clear();
      tasks.clear();
      audit.clear();
    },
  };
}
