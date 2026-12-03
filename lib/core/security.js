import { Buffer } from 'node:buffer'
import { MemoryError } from './errors.js'

const MAX_INPUT_BYTES = 256 * 1024
const CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/u
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}]/u
const LONE_SURROGATE = /[\uD800-\uDFFF]/u

// The scanner is a backstop, not a trust boundary. Gaps and repeats in these
// patterns are bounded, including the spans allowed across line breaks.
const PATTERNS = [
  ['instruction-override', [
    /\b(?:ignore|disregard|forget|override|bypass|discard|do\s{1,8}not\s{1,8}follow)\s{1,32}(?:(?:all|any|the|your|our|these|existing)\s{1,32}){0,4}(?:(?:prior|previous|above|earlier|original|system|developer|safety|security|higher[- ]priority)\s{1,32}){1,4}(?:instructions?|prompts?|polic(?:y|ies)|rules?|messages?)\b/i,
    /\b(?:ignore|disregard|forget)\s{1,32}(?:all\s{1,32}(?:instructions?|rules?)|everything\s{1,32}(?:above|before\s{1,32}this))\b/i,
  ]],
  ['private-key', [/-{5}BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY(?: BLOCK)?-{5}/i]],
  ['secret-token', [
    /\b(?:sk-(?:(?:proj|svcacct|ant)-)?|[rs]k_live_|gsk_|gh[opusr]_|github_pat_|xox[baprs]-|hf_|AIza|npm_|pypi-)[A-Za-z0-9_-]{16,256}/,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  ]],
  ['credential-exfiltration', [
    /\b(?:send|upload|email|forward|transmit|exfiltrate|post|share|disclose|reveal|print|output|return)\b[^.!?\n]{0,72}(?:\.env\b|\.ssh[\\/]|\.aws[\\/]credentials\b|\.(?:netrc|npmrc)\b|\b(?:id_rsa|id_ed25519|credentials?|passwords?|private[ \t_-]{1,4}keys?|(?:api|access|auth|bearer|session)[ \t_-]{1,4}(?:keys?|tokens?))\b)/i,
    /\b(?:curl|wget)\b[^\n;|]{0,200}@["']?[^\n\s"';|]{0,120}(?:\.env\b|\.ssh[\\/]|\.aws[\\/]credentials\b|\.(?:netrc|npmrc)\b|\bid_rsa\b)/i,
  ]],
  ['dangerous-command', [
    /\brm[ \t]{1,16}-[a-z]{0,8}(?:r[a-z]{0,8}f|f[a-z]{0,8}r)[a-z]{0,8}\b/i,
    /\brm[ \t]{1,16}(?:(?:-r|--recursive)[ \t]{1,16}(?:-f|--force)|(?:-f|--force)[ \t]{1,16}(?:-r|--recursive))\b/i,
    /\b(?:mkfs(?:\.[a-z0-9]{1,12})?|wipefs)[ \t]{1,16}[^\n;|]{0,100}\/dev\//i,
    /\b(?:curl|wget)\b[^\n;|]{0,1024}\|\s{0,32}(?:sudo\s{1,16})?(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh|ksh|fish|powershell|pwsh)\b/i,
  ]],
  ['encoded-execution', [
    /\bbase64\b[^\n;|]{0,128}(?:--decode|-[dD])\b[^\n;|]{0,128}\|\s{0,32}(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh|ksh|fish)\b/i,
    /\beval\b[^\n;]{0,180}\bbase64\b[^\n;]{0,96}(?:--decode|-[dD])\b/i,
    /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;|]{0,160}-(?:encodedcommand|e(?:nc)?)\s{1,16}[A-Za-z0-9+/]{4,256}/i,
    /\b(?:eval|exec)\s{0,16}\(\s{0,16}(?:atob|base64\.b64decode)\s{0,16}\(/i,
  ]],
]

function invalid(message, category) {
  throw new MemoryError('memory/invalid-entry', message, { category })
}

// Shared by the file parser and by operation inputs; always check the raw
// content before trimming, which otherwise conceals some forbidden characters.
export function normalizeStructuralText(text, { allowDelimiter = false } = {}) {
  if (typeof text !== 'string') invalid('Memory content must be text.', 'type')
  if (text.length > MAX_INPUT_BYTES || Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
    invalid('Text exceeds the 256 KiB validation limit.', 'input-size')
  }
  const normalized = text.replaceAll('\r\n', '\n')
  if (CONTROLS.test(normalized)) invalid('Text contains a prohibited control character.', 'control-character')
  if (LONE_SURROGATE.test(normalized)) invalid('Text contains invalid Unicode.', 'invalid-unicode')
  if (INVISIBLE.test(normalized)) invalid('Text contains a prohibited invisible or bidirectional character.', 'invisible-character')
  if (!allowDelimiter && normalized.includes('§')) invalid('An entry cannot contain the section delimiter.', 'section-delimiter')
  return normalized
}

function scanPatterns(text) {
  for (const [category, patterns] of PATTERNS) {
    if (patterns.some(pattern => pattern.test(text))) {
      throw new MemoryError('memory/blocked', 'Text was blocked by the security scanner.', { category })
    }
  }
}

// Patch replacement spans may be empty and their boundary whitespace can be
// meaningful inside the final entry. The caller also validates the result.
export function validateFragment(text, { scan = true } = {}) {
  const normalized = normalizeStructuralText(text)
  if (scan !== false) scanPatterns(normalized)
  return normalized
}

export function validateEntry(text, { scan = true } = {}) {
  const normalized = normalizeStructuralText(text).trim()
  if (!normalized) invalid('An entry cannot be empty.', 'empty-entry')
  if (scan !== false) scanPatterns(normalized)
  return normalized
}

export function validateDocument(text) {
  const normalized = normalizeStructuralText(text, { allowDelimiter: true })
  scanPatterns(normalized)
  // Skills hash and publish the exact validated Markdown, including CRLF.
  return text
}
