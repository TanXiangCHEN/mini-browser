/** electron/manager/planner.mjs 的类型声明。 */

export interface PlannedTask {
  id: string;
  title: string;
  project: string;
  label: string;
  channel: 'local' | 'peer';
  acceptance: string;
}

export declare function parsePlan(text: string): PlannedTask[] | null;

export interface PlannerOptions {
  send?: (messages: Record<string, unknown>[], temperature?: number) => Promise<{ text: string }>;
  onLog?: (message: string) => void;
}

export interface Planner {
  plan(input: Record<string, unknown>): Promise<PlannedTask[]>;
}

export declare function createPlanner(options?: PlannerOptions): Planner;
