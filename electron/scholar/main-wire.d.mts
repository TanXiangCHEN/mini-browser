/** S 线学术主进程接线类型声明（TS strict 导入用；运行时不加载）。 */
export function setupScholar(deps?: {
  ipcMain: any;
  app: any;
  proc?: any;
  assertTrustedSender?: ((event: any) => { ok: boolean; error?: string }) | null;
  fetchImpl?: any;
  getWindow?: (() => any) | null;
  dialogImpl?: any;
  aiChat?: any;
  getActiveWc?: (() => any) | null;
}): {
  privacy: any;
  fetchers: any;
  paperCard: any;
  scholarSearch: any;
  library: any;
  session: any;
  status(): any;
};
