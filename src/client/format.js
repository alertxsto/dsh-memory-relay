/**
 * Presentation helpers shared by the section and the overlay toast.
 *
 * Counts come from Host-generated notification/log records and contain only
 * numbers and stable operation keys. Nothing here reads entry text, file
 * content, or model prose.
 */

/** Operation keys a review notification may carry, in display order. */
const COUNT_KEYS = Object.freeze([
  'memoryAdded', 'memoryPatched', 'memoryRemoved',
  'userAdded', 'userPatched', 'userRemoved',
  'memoryBatches', 'skillCreates', 'skillUpdates',
]);

/** @param {unknown} value */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {number} non-negative total for a notification count section.
 */
export function countOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  if (!isRecord(value)) return 0;
  let total = 0;
  for (const item of Object.values(value)) {
    if (typeof item === 'number' && Number.isFinite(item) && item > 0) total += Math.floor(item);
  }
  return total;
}

/**
 * @param {unknown} value
 * @returns {Array<{key: string, count: number}>} known operation counts only.
 */
export function countEntries(value) {
  if (!isRecord(value)) return [];
  const entries = [];
  for (const key of COUNT_KEYS) {
    const item = value[key];
    if (typeof item === 'number' && Number.isFinite(item) && item > 0) {
      entries.push({ key, count: Math.floor(item) });
    }
  }
  return entries;
}

/**
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @param {unknown} event - notification event payload.
 * @returns {string[]} localized verbose operation details.
 */
export function verboseDetails(t, event) {
  if (!isRecord(event)) return [];
  const parts = [];
  for (const section of ['applied', 'staged']) {
    for (const entry of countEntries(event[section])) {
      parts.push(t('toast.op.' + entry.key, { n: formatNumber(entry.count) }));
    }
  }
  return parts;
}

/**
 * @param {unknown} value
 * @returns {string} locale-formatted integer, or a neutral dash.
 */
export function formatNumber(value) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return '—';
  try {
    return number.toLocaleString();
  } catch {
    return String(number);
  }
}

/**
 * @param {unknown} value - ISO timestamp.
 * @returns {string} localized absolute time, or '' when unreadable.
 */
export function formatDateTime(value) {
  if (typeof value !== 'string') return '';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(ms);
  } catch {
    return new Date(ms).toISOString();
  }
}

/**
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @param {unknown} value - ISO timestamp.
 * @param {number} [now] - reference time in milliseconds.
 */
export function relativeTime(t, value, now = Date.now()) {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) return t('pending.relative.unknown');
  const minutes = Math.max(0, Math.floor((now - ms) / 60_000));
  if (minutes < 1) return t('pending.relative.justNow');
  if (minutes < 60) return t('pending.relative.minutes', { n: formatNumber(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('pending.relative.hours', { n: formatNumber(hours) });
  const days = Math.floor(hours / 24);
  if (days < 7) return t('pending.relative.days', { n: formatNumber(days) });
  return formatDateTime(value);
}

function sumReviewCounts(counts) {
  if (!isRecord(counts)) return 0;
  let total = 0;
  for (const key of COUNT_KEYS) {
    const count = counts[key];
    if (Number.isSafeInteger(count) && count > 0) total += count;
  }
  return total;
}

/**
 * @param {unknown} record - review log record.
 * @returns {{applied: number, staged: number}} totals for a recent run.
 */
export function reviewTotals(record) {
  return {
    applied: sumReviewCounts(record?.applied),
    staged: sumReviewCounts(record?.staged),
  };
}
