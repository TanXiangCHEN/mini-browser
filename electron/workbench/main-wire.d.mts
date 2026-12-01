/** 学生工作台主进程接线类型声明（TS strict 导入用；运行时不加载）。 */
export function setupWorkbench(deps: {
  ipcMain: any;
  app: any;
  assertTrustedSender?: ((event: any) => { ok: boolean; error?: string }) | null;
  scholarService?: (() => any) | null;
}): {
  templates: any;
  artifacts: any;
  trace: any;
  review: any;
  status(): any;
};
