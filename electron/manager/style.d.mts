/** electron/manager/style.mjs 的类型声明。 */

export interface AdminStyle {
  id: string;
  label: string;
  hint: string;
  plan: string;
  review: string;
}

export declare const ADMIN_STYLES: Readonly<Record<string, AdminStyle>>;
export declare const DEFAULT_ADMIN_STYLE: string;

export declare function resolveStyle(raw?: unknown): AdminStyle;
export declare function stylePlanInstruction(raw?: unknown): string;
export declare function styleReviewInstruction(raw?: unknown): string;
export declare function publicStyles(): { id: string; label: string; hint: string }[];
