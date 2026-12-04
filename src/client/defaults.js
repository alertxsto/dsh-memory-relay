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
  reviewMode: 'automatic',
  reviewProvider: '',
  reviewModel: '',
  reviewRoute: 'fixed',
  reviewCache: 'safe',
  reviewMemoryNudgeTurns: 10,
  reviewSkillNudgeTurns: 10,
  reviewMaxToolCalls: 8,
  reviewMaxSteps: 12,
  reviewMaxSeedBytes: 256 * 1024,
  reviewExcludedSessionIds: Object.freeze([]),
  reviewReasoningEffort: '',
  reviewMaxOutputTokens: 8000,
  reviewTimeoutMs: 180000,
  reviewSkillsEnabled: false,
  reviewCooldownTurns: 0,
  reviewNotify: 'on',
  maxPending: 20,
});

export const REVIEW_CONSENT_SAFE = 'full-transcript-v1';
export const REVIEW_CONSENT_WARM = 'full-transcript-warm-v1';
export const reviewConsentVersion = (cache) => cache === 'warm' ? REVIEW_CONSENT_WARM : REVIEW_CONSENT_SAFE;

/**
 * Consent bookkeeping for one Review-tab save. `needsConsent` gates the save on
 * the checkbox; `writeVersion` says whether the matching version must be
 * persisted even when no prompt is needed. A warm -> safe downgrade with review
 * off is exactly that case: refuse to leave a warm version on a safe config.
 * @param {Record<string, unknown>} draft
 * @param {Record<string, unknown>} saved
 */
export function reviewConsentPlan(draft = {}, saved = {}) {
  const version = reviewConsentVersion(draft.reviewCache);
  const current = (saved.reviewConsentVersion ?? '') === version;
  const provider = stringValue(draft.reviewProvider, '').trim();
  const model = stringValue(draft.reviewModel, '').trim();
  const savedProvider = stringValue(saved.reviewProvider, '').trim();
  const savedModel = stringValue(saved.reviewModel, '').trim();
  const enabled = draft.reviewEnabled === true;
  const savedAdmitted = savedReviewRoute(saved).reviewEnabled;
  const fixed = draft.reviewRoute === 'fixed';
  const changed = draft.reviewCache !== saved.reviewCache;
  const needsConsent = (enabled || draft.reviewCache === 'warm')
    && (!current
      || changed
      || draft.reviewRoute !== saved.reviewRoute
      || (enabled && !savedAdmitted)
      || (fixed && (provider !== savedProvider || model !== savedModel)));
  return { version, needsConsent, writeVersion: needsConsent || (changed && !enabled) };
}

/**
 * Cache choices for the Review tab. Warm requires the session route because a
 * fixed destination cannot reuse the parent prefix.
 * @param {string} route
 * @returns {Array<{value: string, disabled: boolean}>}
 */
export function cacheChoices(route) {
  return [
    { value: 'safe', disabled: false },
    { value: 'warm', disabled: route === 'fixed' },
  ];
}

/** Integer bounds enforced by the Host schema. */
export const BOUNDS = Object.freeze({
  memoryCharLimit: Object.freeze([400, 20000]),
  userCharLimit: Object.freeze([300, 12000]),
  maxPending: Object.freeze([1, 200]),
  reviewMemoryNudgeTurns: Object.freeze([0, 1000]),
  reviewSkillNudgeTurns: Object.freeze([0, 1000]),
  reviewMaxToolCalls: Object.freeze([1, 100]),
  reviewMaxSteps: Object.freeze([1, 100]),
  reviewMaxSeedBytes: Object.freeze([1, 4 * 1024 * 1024]),
  reviewMaxOutputTokens: Object.freeze([256, 8000]),
  reviewTimeoutMs: Object.freeze([5000, 600000]),
  reviewCooldownTurns: Object.freeze([0, 1000]),
});

/** Locale keys naming each editable numeric field. */
export const FIELD_LABELS = Object.freeze({
  memoryCharLimit: 'memorySettings.charLimit',
  userCharLimit: 'profileSettings.charLimit',
  maxPending: 'memorySettings.maxPending',
  reviewMemoryNudgeTurns: 'review.memoryNudgeTurns',
  reviewSkillNudgeTurns: 'review.skillNudgeTurns',
  reviewMaxToolCalls: 'review.maxToolCalls',
  reviewMaxSteps: 'review.maxSteps',
  reviewMaxSeedBytes: 'review.maxSeedBytes',
  reviewMaxOutputTokens: 'review.maxOutputTokens',
  reviewTimeoutMs: 'review.timeoutMs',
  reviewCooldownTurns: 'review.cooldownTurns',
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
  const saved = savedReviewRoute(value);
  return {
    reviewEnabled: boolValue(value?.reviewEnabled, DEFAULTS.reviewEnabled),
    reviewMode: enumValue(value?.reviewMode, ['manual', 'automatic'], 'automatic'),
    reviewRoute: value?.reviewRouteChosen === true || (saved.reviewProvider && saved.reviewModel)
      ? saved.reviewRoute
      : 'session',
    reviewCache: enumValue(value?.reviewCache, ['safe', 'warm'], DEFAULTS.reviewCache),
    reviewProvider: stringValue(value?.reviewProvider, DEFAULTS.reviewProvider),
    reviewModel: stringValue(value?.reviewModel, DEFAULTS.reviewModel),
    reviewExcludedText: excluded.join('\n'),
    reviewReasoningEffort: stringValue(value?.reviewReasoningEffort, DEFAULTS.reviewReasoningEffort),
    reviewSkillsEnabled: boolValue(value?.reviewSkillsEnabled, DEFAULTS.reviewSkillsEnabled),
    reviewNotify: enumValue(value?.reviewNotify, ['off', 'on', 'verbose'], DEFAULTS.reviewNotify),
    reviewMemoryNudgeTurns: String(numberValue(value?.reviewMemoryNudgeTurns, DEFAULTS.reviewMemoryNudgeTurns)),
    reviewSkillNudgeTurns: String(numberValue(value?.reviewSkillNudgeTurns, DEFAULTS.reviewSkillNudgeTurns)),
    reviewMaxToolCalls: String(numberValue(value?.reviewMaxToolCalls, DEFAULTS.reviewMaxToolCalls)),
    reviewMaxSteps: String(numberValue(value?.reviewMaxSteps, DEFAULTS.reviewMaxSteps)),
    reviewMaxSeedBytes: String(numberValue(value?.reviewMaxSeedBytes, DEFAULTS.reviewMaxSeedBytes)),
    reviewMaxOutputTokens: String(numberValue(value?.reviewMaxOutputTokens, DEFAULTS.reviewMaxOutputTokens)),
    reviewTimeoutMs: String(numberValue(value?.reviewTimeoutMs, DEFAULTS.reviewTimeoutMs)),
    reviewCooldownTurns: String(numberValue(value?.reviewCooldownTurns, DEFAULTS.reviewCooldownTurns)),
  };
}

/**
 * Project the saved ConfigForm value into the values the Run-now action uses.
 * @param {Record<string, unknown>} value
 */
export function savedReviewRoute(value) {
  const reviewCache = enumValue(value?.reviewCache, ['safe', 'warm'], DEFAULTS.reviewCache);
  const reviewRoute = enumValue(value?.reviewRoute, ['session', 'fixed'], DEFAULTS.reviewRoute);
  return {
    // Mirrors Host `reviewAdmitted`: a warm review cannot run on a fixed route,
    // and the stored consent version must match the saved cache mode.
    reviewEnabled: value?.reviewEnabled === true && !(reviewCache === 'warm' && reviewRoute === 'fixed')
      && value?.reviewConsentVersion === reviewConsentVersion(reviewCache),
    reviewCache,
    reviewRoute,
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
