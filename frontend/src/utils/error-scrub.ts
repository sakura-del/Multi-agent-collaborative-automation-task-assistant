/**
 * 前端错误信息的隐私脱敏（Issue #168）。
 *
 * 与后端 `app/core/error_scrub.py` 保持同一套规则；区别在于前端只能拿到
 * 字符串与 JSON 结构，因此这里只做文本替换与对象浅层遍历，目标是不把
 * JWT / API Key / 密码查询参数 / PEM 私钥上报到监控库。
 */

const REDACTED = "[REDACTED]";

/** 常见密钥形态：JWT、Bearer、sk-/ghp_/AIza 前缀、PEM 私钥。 */
const SECRET_PATTERNS: RegExp[] = [
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/** URL 查询串里的敏感键（password/token 等）整段替换。 */
const SENSITIVE_QUERY_RE = /([?&](?:password|passwd|pwd|token|access_token|refresh_token|api_key|apikey|key|secret)=)[^&#\s]*/gi;

const SENSITIVE_KEY_RE = /(password|passwd|pwd|token|secret|api_key|apikey|authorization|cookie|private_key|session)/i;

const MAX_TEXT_CHARS = 4000;
const MAX_DEPTH = 6;
const MAX_ITEMS = 40;

function scrubTextText(value: string): string {
  let text = value;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, REDACTED);
  }
  text = text.replace(SENSITIVE_QUERY_RE, `$1${REDACTED}`);
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}…` : text;
}

/** 脱敏单段文本（JWT / Bearer / 前缀密钥 / URL 敏感查询参数）。 */
export function scrubText(value: string): string {
  return scrubTextText(value);
}

/** 脱敏任意值（深度/数量受限，避免异常 context 过大）。 */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return scrubTextText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (depth >= MAX_DEPTH) return "[depth-limit]";
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ITEMS).map((item) => scrubValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS);
    for (const [key, item] of entries) {
      if (SENSITIVE_KEY_RE.test(key)) {
        result[key] = REDACTED;
        continue;
      }
      result[key] = scrubValue(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

/** 脱敏上下文对象（非对象输入直接转字符串再脱敏）。 */
export function scrubContext(context: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!context) return {};
  const scrubbed = scrubValue(context);
  return scrubbed && typeof scrubbed === "object" && !Array.isArray(scrubbed)
    ? (scrubbed as Record<string, unknown>)
    : { value: String(scrubbed) };
}
