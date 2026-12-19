export interface ShapeLimits {
  readonly depth: 6;
  readonly objectKeys: 64;
  readonly arrayItems: 200;
  readonly stringChars: 64000;
}

export type ShapeResult<T = unknown> =
  { ok: true; value: T } | { ok: false; code: string; error: string; path: string };

export const SHAPE_LIMITS: ShapeLimits;
export function validateShapeSchema(schema: Record<string, unknown>): ShapeResult<undefined>;
export function shapeArguments(
  schema: Record<string, unknown>,
  args?: Record<string, unknown>,
): ShapeResult<Record<string, unknown>>;
