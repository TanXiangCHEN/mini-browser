/** electron/agent/actions.mjs 的类型声明。只声明测试实际使用的导出。 */

export declare function normalizeAgentUrl(input: unknown): string;
export declare function targetOf(
  p?: Record<string, unknown>,
): number | string | { text: string } | { selector: string };

export interface AgentActionsResult {
  ok?: boolean;
  [key: string]: unknown;
}

export interface AgentActionsDeps {
  activeWc?: () => unknown;
  wcFor?: (tabId: string) => unknown;
  activeTabId?: () => string;
  canNavigate?: (url: string) => boolean;
  stepDelay?: number;
  desktopAgent?: () => unknown;
  scholarService?: () => unknown;
  axSession?: (wc: unknown) => import('./ax.mjs').AxSession | null | undefined;
  visionSession?: (wc: unknown) => import('./vision.mjs').VisionSession | null | undefined;
  openInUI?: (url: string, newTab: boolean) => Promise<string>;
  activateInUI?: (id: string) => Promise<void>;
  closeInUI?: (id: string) => Promise<void>;
  screenshot?: (wc: unknown) => Promise<{ dataURL: string; width?: number; height?: number }>;
}

export declare function createAgentActions(deps?: AgentActionsDeps): {
  run(
    name: string,
    params?: Record<string, unknown>,
    ctx?: Record<string, unknown>,
  ): Promise<AgentActionsResult>;
  normalizeAgentUrl: typeof normalizeAgentUrl;
  targetOf: typeof targetOf;
};
