import z from '@deepseek-ai/schemastery';
import { MemoryError } from './core/errors.js';

export const defaults = Object.freeze({
  enabled: true, memoryEnabled: true, userEnabled: true, storageDir: '',
  memoryCharLimit: 3200, userCharLimit: 2000, writeApproval: false, securityScan: true,
  reviewEnabled: false, reviewMode: 'automatic', reviewProvider: '', reviewModel: '',
  reviewRoute: 'fixed', reviewRouteChosen: false, reviewCache: 'safe', reviewConsentVersion: '',
  reviewMemoryNudgeTurns: 10, reviewSkillNudgeTurns: 10,
  reviewMaxToolCalls: 8, reviewMaxSteps: 12, reviewMaxSeedBytes: 256 * 1024,
  reviewExcludedSessionIds: Object.freeze([]), reviewReasoningEffort: '',
  reviewMaxTranscriptChars: 24000, reviewMaxOutputTokens: 8000, reviewAuthorMaxOutputTokens: 4000,
  reviewTimeoutMs: 180000, reviewSkillsEnabled: false, reviewCooldownTurns: 0, reviewNotify: 'on',
  maxPending: 20, reviewMinChars: 120,
});
export const REVIEW_CONSENT_SAFE = 'full-transcript-v1';
export const REVIEW_CONSENT_WARM = 'full-transcript-warm-v1';
export const consentVersionFor = cache => cache === 'warm' ? REVIEW_CONSENT_WARM : REVIEW_CONSENT_SAFE;
export function reviewAdmitted(config) {
  if (config?.reviewEnabled !== true) return false;
  if (config.reviewCache === 'warm' && config.reviewRoute === 'fixed') return false;
  return config.reviewConsentVersion === consentVersionFor(config.reviewCache);
}
const restartRequired = new Set(['enabled','memoryEnabled','userEnabled','storageDir']);
const integers = {
  memoryCharLimit: [400, 20000], userCharLimit: [300, 12000], reviewMaxTranscriptChars: [2000, 200000],
  reviewMaxOutputTokens: [256, 8000], reviewAuthorMaxOutputTokens: [256, 16000], reviewTimeoutMs: [5000, 600000],
  reviewCooldownTurns: [0, 1000], maxPending: [1, 200], reviewMinChars: [0, 10000],
  reviewMemoryNudgeTurns: [0, 1000], reviewSkillNudgeTurns: [0, 1000],
  reviewMaxToolCalls: [1, 100], reviewMaxSteps: [1, 100], reviewMaxSeedBytes: [1, 4 * 1024 * 1024],
};
const enums = {
  reviewMode: ['manual','automatic'], reviewNotify: ['off','on','verbose'],
  reviewRoute: ['fixed','session'], reviewCache: ['safe','warm'],
};
const settingError = (field, message) => new MemoryError('memory/invalid-config', message, {field});

function schemaFor(key,value) {
  const schema = (integers[key] ? z.number().step(1).min(integers[key][0]).max(integers[key][1])
    : enums[key] ? z.union(enums[key].map(item => z.const(item)))
    : typeof value === 'boolean' ? z.boolean()
    : Array.isArray(value) ? z.array(z.string())
    : z.string()).default(Array.isArray(value) ? [] : value);
  return restartRequired.has(key) ? schema : schema.volatile();
}

export const Config = z.object(Object.fromEntries(Object.entries(defaults).map(([key,value]) => [key,schemaFor(key,value)])));

function cleanString(value, limit) {
  if (typeof value !== 'string' || value.length > limit || !value.isWellFormed()) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || (code >= 127 && code <= 159)) return false;
  }
  return true;
}

export function readConfig(config = {}) {
  const result = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const field = config[key];
    const raw = field && typeof field.get === 'function' ? field.get() : field;
    const value = raw === undefined ? fallback : raw;
    if (integers[key]) {
      const [min,max] = integers[key];
      if (!Number.isInteger(value) || value < min || value > max) throw settingError(key,'Invalid integer setting.');
    } else if (enums[key]) {
      if (!enums[key].includes(value)) throw settingError(key,'Unsupported setting value.');
    } else if (Array.isArray(fallback)) {
      if (!Array.isArray(value) || value.length > 200 || value.some(id => !cleanString(id, 128) || !id.length)) throw settingError(key,'Invalid session exclusion list.');
    } else if (typeof value !== typeof fallback) {
      throw settingError(key,'Incorrect setting type.');
    } else if (typeof value === 'string') {
      if (!cleanString(value, key === 'storageDir' ? 4096 : 256)) throw settingError(key,'Invalid text setting.');
      if (key !== 'storageDir' && value !== value.trim()) throw settingError(key,'Setting must not have surrounding whitespace.');
    }
    result[key] = Array.isArray(value) ? Object.freeze([...value]) : value;
  }
  if (result.reviewEnabled && result.reviewRoute === 'fixed' && (!result.reviewProvider || !result.reviewModel)) {
    throw settingError('reviewEnabled','Fixed review requires an explicit provider and model.');
  }
  if (result.reviewMinChars > result.reviewMaxTranscriptChars) throw settingError('reviewMinChars','The review minimum cannot exceed its transcript limit.');
  return Object.freeze(result);
}

/**
 * Save-time cross-field rules for the warm cache. Kept out of readConfig on
 * purpose: R2 says a persisted mismatch disables review, it must not make the
 * plugin config unreadable. The settings boundary (Config['~standard']) rejects
 * these combinations before they are written.
 * @returns {{field: string, message: string}|null}
 */
export function warmSettingIssue(config) {
  if (config.reviewCache !== 'warm') return null;
  if (config.reviewRoute !== 'session') {
    return {field:'reviewCache',message:'Warm review requires the session route.'};
  }
  if (config.reviewConsentVersion !== REVIEW_CONSENT_WARM) {
    return {field:'reviewConsentVersion',message:'Warm review requires the warm transcript consent.'};
  }
  return null;
}

// rc.5 consumes Standard Schema; Schemastery 3.19.0 has no cross-field .check().
// Keep the native schema for shape, settings projection and volatile dispatch.
const nativeStandard = Config['~standard'];
Object.defineProperty(Config,'~standard',{ value:{...nativeStandard,validate(input) {
  const decoded = nativeStandard.validate(input);
  if (decoded.issues) return decoded;
  let config;
  try { config = readConfig(decoded.value); } catch (error) {
    if (!(error instanceof MemoryError)) throw error;
    return {issues:[{message:error.message,path:[error.details.field]}]};
  }
  const issue = warmSettingIssue(config);
  if (issue) return {issues:[{message:issue.message,path:[issue.field]}]};
  return decoded;
}} });

export function targetPolicy(config,target) {
  const current = readConfig(config);
  if (target !== 'memory' && target !== 'user') throw new MemoryError('memory/invalid-request','Unknown memory target.');
  return {enabled:current.enabled && current[target+'Enabled'], limit:current[target+'CharLimit'], scan:current.securityScan};
}
