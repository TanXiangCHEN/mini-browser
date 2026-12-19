export declare const DESKTOP_EMERGENCY_ACCELERATOR: string;
export declare function registerDesktopEmergencyStop(options: Record<string, unknown>): {
  ok: boolean;
  code?: string;
  accelerator?: string;
  dispose(): void;
};
