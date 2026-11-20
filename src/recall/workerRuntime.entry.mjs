// worker 入口（纯 JS）。说明见 storeWorker.entry.mjs。
import { tsImport } from 'tsx/esm/api';

await tsImport('./workerRuntime.ts', import.meta.url);
