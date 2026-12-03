/**
 * Client-side mirror of the volatile configuration fields and their bounds.
 *
 * The Host schema stays authoritative; these values only project the shared
 * ConfigForm snapshot into the editor drafts and explain invalid input before
 * a mutation is attempted. Activation-only fields are read from the owner state
 * route instead (they require a plugin reload).
 */

/** Volatile defaults, matching lib/config.js. */
export const DEFAULTS = Object.freeze({
  memoryCharLimit: 3200,
  userCharLimit: 2000,
  writeApproval: false,
  securityScan: true,
  reviewEnabled: false,
  reviewMode: 'manual',
  reviewProvider: '',
  reviewModel: '',
  reviewExcludedSessionIds: Object.freeze([]),
  reviewReasoningEffort: '',
  reviewMaxTranscriptChars: 24000,
  reviewMaxOutputTokens: 1800,
  reviewAuthorMaxOutputTokens: 4000,
  reviewTimeoutMs: 90000,
  reviewSkillsEnabled: false,
  reviewCooldownTurns: 0,
  reviewNotify: 'on',
  maxPending: 20,
  reviewMinChars: 120,
});

/** Integer bounds enforced by the Host schema. */
export const BOUNDS = Object.freeze({
  memoryCharLimit: Object.freeze([400, 20000]),
  userCharLimit: Object.freeze([300, 12000]),
  maxPending: Object.freeze([1, 200]),
  reviewMaxTranscriptChars: Object.freeze([2000, 200000]),
  reviewMaxOutputTokens: Object.freeze([256, 8000]),
  reviewAuthorMaxOutputTokens: Object.freeze([256, 16000]),
  reviewTimeoutMs: Object.freeze([5000, 600000]),
  reviewCooldownTurns: Object.freeze([0, 1000]),
  reviewMinChars: Object.freeze([0, 10000]),
});

/** Locale keys naming each editable numeric field. */
export const FIELD_LABELS = Object.freeze({
  memoryCharLimit: 'memorySettings.charLimit',
  userCharLimit: 'profileSettings.charLimit',
  maxPending: 'memorySettings.maxPending',
  reviewMaxTranscriptChars: 'review.maxTranscriptChars',
  reviewMaxOutputTokens: 'review.maxOutputTokens',
  reviewAuthorMaxOutputTokens: 'review.authorMaxOutputTokens',
  reviewTimeoutMs: 'review.timeoutMs',
  reviewCooldownTurns: 'review.cooldownTurns',
  reviewMinChars: 'review.minChars',
});

/**
 * @param {unknown} value - form snapshot.
 * @returns {string|null} locale key explaining why edits are unavailable.
 */
export function configGate(value) {
  if (value === undefined || value === null) return 'form.loading';
  if (value.status === 'unavailable') return 'form.unavailable';
  if (value.status === 'loading') return 'form.loading';
  if (value.writable !== true) return 'form.readonly';
  if (value.revision === undefined || value.revision === null) return 'form.noRevision';
  if (value.value === null || typeof value.value !== 'object' || Array.isArray(value.value)) return 'form.loading';
  return null;
}

/** @param {unknown} value @param {boolean} fallback */
function boolValue(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** @param {unknown} value @param {string} fallback */
function stringValue(value, fallback) {
  return typeof value === 'string' ? value : fallback;
}

/** @param {unknown} value @param {number} fallback */
function numberValue(value, fallback) {
  return Number.isSafeInteger(value) ? value : fallback;
}

/** @param {unknown} value @param {readonly string[]} allowed @param {string} fallback */
function enumValue(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

/**
 * Project the ConfigForm value into the Profile tab's editable draft.
 * @param {Record<string, unknown>} value
 */
export function projectProfile(value) {
  return {
    userCharLimit: numberValue(value?.userCharLimit, DEFAULTS.userCharLimit),
  };
}

/**
 * Project the ConfigForm value into the Agent memory tab's editable draft.
 * @param {Record<string, unknown>} value
 */
export function projectAgentPolicy(value) {
  return {
    memoryCharLimit: numberValue(value?.memoryCharLimit, DEFAULTS.memoryCharLimit),
    writeApproval: boolValue(value?.writeApproval, DEFAULTS.writeApproval),
    securityScan: boolValue(value?.securityScan, DEFAULTS.securityScan),
    maxPending: numberValue(value?.maxPending, DEFAULTS.maxPending),
  };
}

/**
 * Project the ConfigForm value into the Review tab's editable draft. Numeric
 * fields stay strings so an in-progress input is never coerced into a value
 * the user did not type; validation parses them on save.
 * @param {Record<string, unknown>} value
 */
export function projectReview(value) {
  const excluded = Array.isArray(value?.reviewExcludedSessionIds)
    ? value.reviewExcludedSessionIds.filter((id) => typeof id === 'string')
    : DEFAULTS.reviewExcludedSessionIds;
  return {
    reviewEnabled: boolValue(value?.reviewEnabled, DEFAULTS.reviewEnabled),
    reviewMode: enumValue(value?.reviewMode, ['manual', 'automatic'], DEFAULTS.reviewMode),
    reviewProvider: stringValue(value?.reviewProvider, DEFAULTS.reviewProvider),
    reviewModel: stringValue(value?.reviewModel, DEFAULTS.reviewModel),
    reviewExcludedText: excluded.join('\n'),
    reviewReasoningEffort: stringValue(value?.reviewReasoningEffort, DEFAULTS.reviewReasoningEffort),
    reviewSkillsEnabled: boolValue(value?.reviewSkillsEnabled, DEFAULTS.reviewSkillsEnabled),
    reviewNotify: enumValue(value?.reviewNotify, ['off', 'on', 'verbose'], DEFAULTS.reviewNotify),
    reviewMaxTranscriptChars: String(numberValue(value?.reviewMaxTranscriptChars, DEFAULTS.reviewMaxTranscriptChars)),
    reviewMaxOutputTokens: String(numberValue(value?.reviewMaxOutputTokens, DEFAULTS.reviewMaxOutputTokens)),
    reviewAuthorMaxOutputTokens: String(numberValue(value?.reviewAuthorMaxOutputTokens, DEFAULTS.reviewAuthorMaxOutputTokens)),
    reviewTimeoutMs: String(numberValue(value?.reviewTimeoutMs, DEFAULTS.reviewTimeoutMs)),
    reviewCooldownTurns: String(numberValue(value?.reviewCooldownTurns, DEFAULTS.reviewCooldownTurns)),
    reviewMinChars: String(numberValue(value?.reviewMinChars, DEFAULTS.reviewMinChars)),
  };
}

/**
 * Project the saved ConfigForm value into the values the Run-now action uses.
 * @param {Record<string, unknown>} value
 * @returns {{reviewEnabled: boolean, reviewMode: string, reviewProvider: string, reviewModel: string}}
 */
export function savedReviewRoute(value) {
  return {
    reviewEnabled: boolValue(value?.reviewEnabled, DEFAULTS.reviewEnabled),
    reviewMode: enumValue(value?.reviewMode, ['manual', 'automatic'], DEFAULTS.reviewMode),
    reviewProvider: stringValue(value?.reviewProvider, DEFAULTS.reviewProvider).trim(),
    reviewModel: stringValue(value?.reviewModel, DEFAULTS.reviewModel).trim(),
  };
}

/**
 * Parse the exclusions textarea.
 * @param {unknown} text
 * @returns {{ids: string[], error: boolean}}
 */
export function parseExcludedIds(text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const error = lines.length > 200
    || lines.some((id) => id.length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(id));
  return { ids: lines, error };
}

/**
 * @param {unknown} value - draft field value.
 * @returns {number|null} integer, or null when the text is not an integer.
 */
export function parseInteger(value) {
  const text = String(value ?? '').trim();
  if (!/^-?\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

/**
 * @param {number} number - parsed value.
 * @param {readonly [number, number]} bounds - inclusive range.
 */
export function inBounds(number, bounds) {
  return Number.isSafeInteger(number) && number >= bounds[0] && number <= bounds[1];
}

export function rebaseConfigDraft(base, edits) {
  const draft = { ...base };
  let conflict = false;
  for (const [key, edit] of Object.entries(edits)) {
    draft[key] = edit.value;
    if (!Object.is(base[key], edit.from) && !Object.is(base[key], edit.value)) conflict = true;
  }
  return { draft, conflict };
}
