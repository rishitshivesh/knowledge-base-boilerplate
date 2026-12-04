/** Credential redaction for logs, run records and exported configuration. */
const MAX_DEPTH = 6;
const MAX_STRING = 2000;
export const REDACTED = "[redacted]";

const SECRET_PATTERNS = [
  [/\bbearer\s+\S+/gi, `Bearer ${REDACTED}`],
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, `$1${REDACTED}@`],
  [
    /([?&](?:token|access_token|api_key|apikey|password|secret|sig|key)=)[^&\s]*/gi,
    `$1${REDACTED}`,
  ],
  [/\bbasic\s+\S{8,}/gi, `Basic ${REDACTED}`],
  [
    /\b(?:ghp_|gho_|ghs_|github_pat_|xox[abprs]-|AKIA)[A-Za-z0-9_-]{10,}/g,
    REDACTED,
  ],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    REDACTED,
  ],
  [
    /\b(password|passphrase|token|secret|api_key|authorization|cookie)\b\s*[:=]\s*\S+/gi,
    `$1=${REDACTED}`,
  ],
];

const SENSITIVE_KEY =
  /token|secret|password|passwd|key|auth|cookie|credential|bearer/;

/** Lowercase and strip separators so accessToken, access_token and x-api-key compare alike. */
export const normalizeKey = (key) =>
  String(key).toLowerCase().replace(/[-_]/g, "");

export const isSensitiveKey = (key) => SENSITIVE_KEY.test(normalizeKey(key));

function redactString(value) {
  let out = value;
  for (const [pattern, replacement] of SECRET_PATTERNS)
    out = out.replace(pattern, replacement);
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}...` : out;
}

/** Booleans and null carry no secret (for example `authorized: true`). */
const isInert = (v) => v === null || v === undefined || typeof v === "boolean";

/** Redact credential-like content from a string or (deeply) from an object. Returns new values. */
export function redact(value, depth = 0) {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      isSensitiveKey(k) && !isInert(v) ? REDACTED : redact(v, depth + 1),
    ]),
  );
}
