import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AUTOMATION_TOOL_DEFS,
  CLI_TOOL_DEFS,
  DOC_TOOL_DEFS,
  MEMORY_TOOL_DEFS,
  PLAN_TOOL_DEF,
  S3_TOOL_DEFS,
  TOOL_DEFS,
  WEB_TOOL_DEFS,
  WORKSPACE_TOOL_DEFS,
} from '../electron/aichat/session.mjs';

describe('aichat tool definition parity', () => {
  it('keeps the pre-extraction model schema byte-for-byte stable', () => {
    const value = {
      TOOL_DEFS,
      PLAN_TOOL_DEF,
      MEMORY_TOOL_DEFS,
      S3_TOOL_DEFS,
      WEB_TOOL_DEFS,
      WORKSPACE_TOOL_DEFS,
      DOC_TOOL_DEFS,
      AUTOMATION_TOOL_DEFS,
      CLI_TOOL_DEFS,
    };
    expect(createHash('sha256').update(JSON.stringify(value)).digest('hex')).toBe(
      '2a733934867dec1927403675cc99a914d68eb269f5718d5639aa63fda7b9dfd1',
    );
  });
});
