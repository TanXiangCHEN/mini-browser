// worker 入口（纯 JS）。
// Node 22.22 起原生 strip-only TS 加载器会接管 .ts worker，但它既不会补全
// 无扩展名的相对导入，也不支持 constructor parameter property。
// 这里在 worker 线程内显式注册 tsx loader，再加载 TS 实现，绕开上述限制。
import { tsImport } from "tsx/esm/api";

await tsImport("./storeWorker.ts", import.meta.url);
