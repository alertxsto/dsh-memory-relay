/** Best-effort outbound redaction. Heuristic: it is not a guarantee. */
const PATTERNS = [
  [/-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]{0,6000}?-----END PGP PRIVATE KEY BLOCK-----/g, '[redacted private key]'],
  [/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----([\s\S]{0,6000}?)-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g, '[redacted private key]'],
  [/\b(?:sk-(?:(?:proj|svcacct|ant)-)?|gsk_|gh[opusr]_|github_pat_|xox[a-z]{1,2}-|hf_|AIza|npm_|pypi-)[A-Za-z0-9_-]{10,256}/g, '[redacted credential]'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted credential]'],
  [/\b(?:Authorization|Proxy-Authorization|Cookie|Set-Cookie)\s*:\s*[^\r\n]{1,600}/gi, '[redacted header]'],
  [/\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|bearer)\b\s*[:=]\s*[^\s'";,]{4,200}/gi, '[redacted secret]'],
  [/(?<![\w-])["']?(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|bearer)["']?\s*[:=]\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)/gi, '[redacted secret]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{12,400}=*/g, 'Bearer [redacted]'],
];

export function redactText(text) {
  if (typeof text !== 'string') return '';
  let value = text;
  for (const [pattern, replacement] of PATTERNS) value = value.replace(pattern, replacement);
  return value;
}

export function redactDeep(value) {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /token|secret|password|authorization|cookie|key/i.test(key) ? '[redacted field]' : redactDeep(item)]));
  }
  return value;
}
