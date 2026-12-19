/** Trusted main-process global emergency stop. */

export const DESKTOP_EMERGENCY_ACCELERATOR = "Control+Alt+Shift+Escape";

export function registerDesktopEmergencyStop({
  globalShortcut,
  accelerator = DESKTOP_EMERGENCY_ACCELERATOR,
  onStop,
  onError = () => {},
} = {}) {
  if (!globalShortcut || typeof globalShortcut.register !== "function") {
    return { ok: false, code: "SHORTCUT_UNAVAILABLE", dispose: () => {} };
  }
  if (typeof onStop !== "function") {
    return { ok: false, code: "STOP_HANDLER_MISSING", dispose: () => {} };
  }
  try {
    globalShortcut.unregister?.(accelerator);
    const registered = globalShortcut.register(accelerator, () => {
      try {
        onStop("global emergency stop");
      } catch (error) {
        onError(error);
      }
    });
    return registered === false
      ? {
          ok: false,
          code: "SHORTCUT_CONFLICT",
          dispose: () => globalShortcut.unregister?.(accelerator),
        }
      : {
          ok: true,
          accelerator,
          dispose: () => globalShortcut.unregister?.(accelerator),
        };
  } catch (error) {
    onError(error);
    return {
      ok: false,
      code: "SHORTCUT_FAILED",
      error: String(error?.message || error),
      dispose: () => {},
    };
  }
}
