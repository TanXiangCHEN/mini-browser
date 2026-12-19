/** Shared text safety checks for workspace rules, grep and line reads. */

const SENSITIVE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/i,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|passwd|password)\s*[:=]\s*\S{4,}/i,
  /\b(?:document\.cookie|Set-Cookie\s*:|cookie\s*[:=])/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:^|[\s"'=])[A-Za-z0-9+/]{48,}={0,2}[+/][A-Za-z0-9+/=]*/,
];

export function hasSensitiveWorkspaceText(text) {
  return SENSITIVE_PATTERNS.some((regex) => regex.test(String(text || "")));
}

export function isBinaryBuffer(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  return bytes.subarray(0, Math.min(bytes.length, 8192)).includes(0);
}
