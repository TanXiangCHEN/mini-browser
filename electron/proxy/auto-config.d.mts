/** electron/proxy/auto-config.mjs 的类型声明：只声明实际导出。 */

export declare const DEFAULT_PROBE_PORTS: readonly number[];
export declare const LOOPBACK_HOSTS: readonly string[];

export interface ProxyCandidate {
  ok: true;
  url: string;
  scheme: string;
  hostPort: string;
  latencyMs: number;
}

export interface DiscoverResult {
  ok: boolean;
  targetHost?: string;
  candidates: ProxyCandidate[];
  scanned: number;
  error?: string;
  authRequired?: boolean;
}

export interface AutoProxyDiscovery {
  discover(options: {
    target: string;
    preferred?: string;
    envProxy?: string;
    targetPort?: number;
  }): Promise<DiscoverResult>;
  verifyCandidate(options: {
    url: string;
    targetHost: string;
    targetPort?: number;
  }): Promise<ProxyCandidate | { ok: false; url: string; error: string; authRequired?: boolean }>;
}

export declare function createAutoProxyDiscovery(options?: {
  netImpl?: unknown;
  tlsImpl?: unknown;
  ports?: readonly number[];
  hosts?: readonly string[];
  timeoutMs?: number;
  concurrency?: number;
  now?: () => number;
  env?: Record<string, string | undefined>;
}): AutoProxyDiscovery;

export interface AutoProxySetting {
  enabled: boolean;
  target: string;
  proxyUrl: string;
  lastGoodAt: number;
}

export interface AutoProxyStateStore {
  readAutoProxy(): AutoProxySetting;
  writeAutoProxy(config: Partial<AutoProxySetting>): void;
  readExtraHosts(): string[];
  writeExtraHosts(hosts: string[]): void;
  writeProxySetting(url: string): void;
}

export interface AutoProxyRunResult {
  ok: boolean;
  proxyUrl?: string;
  targetHost?: string;
  candidateCount?: number;
  latencyMs?: number;
  extraHosts?: string[];
  hostCount?: number;
  split?: boolean;
  auto?: AutoProxySetting;
  error?: string;
  scanned?: number;
  authRequired?: boolean;
}

export interface AutoProxyController {
  run(options?: {
    target?: string;
    extraHosts?: string[] | string;
    enabled?: boolean;
    persist?: boolean;
    split?: boolean;
    preferred?: string;
    envProxy?: string;
  }): Promise<AutoProxyRunResult>;
  restoreOnStart(): Promise<AutoProxyRunResult | null>;
  status(): AutoProxySetting & { lastResult?: AutoProxyRunResult | null };
}

export declare function createAutoProxyController(options: {
  discovery: AutoProxyDiscovery;
  stateStore: AutoProxyStateStore;
  applyProxy: (url: string, split?: boolean) => Promise<{ mode: string; error?: string }>;
  log?: (message: string) => void;
  now?: () => number;
}): AutoProxyController;
