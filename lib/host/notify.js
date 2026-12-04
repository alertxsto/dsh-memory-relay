/** Notification and review-log storage under one private memory root. */
import { appendFileSync, closeSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryError } from '../core/errors.js';
import { strictJSON } from '../core/json.js';
import { atomicWrite, createLock, privateDirectory } from '../core/store.js';

export const LOG_FILE = 'review.jsonl';
export const NOTIFY_FILE = 'notify.json';
const LOG_MAX_BYTES = 512 * 1024;
const LOG_KEEP = 200;
// A single request prefix cannot plausibly exceed this; bounding keeps a
// compromised/deluded provider number from becoming an unbounded persisted
// field like every other count in the record.
const CACHE_READ_MAX = 1_000_000;
const STATUS = new Set(['ok','partial','failed','skipped']);
const RESULTS = new Set(['none','memory','skill','memory+skill']);
const code = value => value == null || (typeof value === 'string' && /^[A-Z_]{2,64}$/.test(value));
const io = () => new MemoryError('memory/io','Review log storage is unavailable.');

const countMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([, n]) => Number.isSafeInteger(n) && n >= 0 && n <= 1000)) : {};

/** Keep only stable codes and host counts; never free text from a model. */
function safeRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { ts, sessionId, turn, status, model, durationMs, applied, staged, error, result, jobId, route, reason, toolCalls, cacheReadTokens, cacheMiss } = value;
  if (typeof ts !== 'string' || !Number.isFinite(Date.parse(ts))) return null;
  if (typeof sessionId !== 'string' || sessionId.length > 128) return null;
  if (!Number.isSafeInteger(turn) || turn < 1) return null;
  if (!STATUS.has(status)) return null;
  if (model === null || typeof model !== 'object') return null;
  if (typeof model.provider !== 'string' || typeof model.model !== 'string') return null;
  if (!Number.isSafeInteger(durationMs) || durationMs < 0) return null;
  if (!code(error) || !code(reason)) return null;
  if (result !== undefined && !RESULTS.has(result)) return null;
  if (jobId !== undefined && (typeof jobId !== 'string' || !/^review-[a-z0-9-]{1,64}$/.test(jobId))) return null;
  if (route !== undefined && route !== 'fixed' && route !== 'session') return null;
  if (toolCalls !== undefined && (!Number.isSafeInteger(toolCalls) || toolCalls < 0 || toolCalls > 1000)) return null;
  if (cacheReadTokens !== undefined && (!Number.isSafeInteger(cacheReadTokens) || cacheReadTokens < 0
    || cacheReadTokens > CACHE_READ_MAX)) return null;
  if (cacheMiss !== undefined && typeof cacheMiss !== 'boolean') return null;
  return { ts, sessionId, turn, status,
    model: { provider: model.provider.slice(0,120), model: model.model.slice(0,120) },
    durationMs, applied: countMap(applied), staged: countMap(staged),
    result, jobId, route, toolCalls,
    ...(cacheReadTokens !== undefined && { cacheReadTokens }),
    ...(cacheMiss !== undefined && { cacheMiss }),
    reason: reason ?? null, error: error ?? null };
}

function parseRecords(text) {
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const record = safeRecord(strictJSON(line)); if (record) records.push(record); } catch { /* skip corrupt line */ }
  }
  return records;
}

function readText(path) {
  try { return readFileSync(path,'utf8'); } catch { return null; }
}

export function createNotifications(root) {
  root = privateDirectory(root);
  const logPath = join(root, LOG_FILE);
  const notifyPath = join(root, NOTIFY_FILE);
  const logLock = createLock();
  const notifyLock = createLock();

  function rotateIfNeeded() {
    let size;
    try { size = statSync(logPath).size; } catch { return; }
    if (size <= LOG_MAX_BYTES) return;
    const text = readText(logPath) ?? '';
    const kept = text.split('\n').filter(line => line.trim()).slice(-LOG_KEEP);
    const temp = logPath + '.rotate';
    try { unlinkSync(temp); } catch { /* absent */ }
    writeFileSync(temp, kept.length ? kept.join('\n') + '\n' : '', { mode: 0o600, flag: 'wx' });
    const fd = openSync(temp,'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, logPath);
  }

  function readNotify() {
    const text = readText(notifyPath);
    if (text === null) return { seq: 0, event: null };
    try {
      const value = strictJSON(text);
      if (!Number.isSafeInteger(value.seq) || value.seq < 0) return { seq: 0, event: null };
      return { seq: value.seq, event: value.event ?? null };
    } catch { return { seq: 0, event: null }; }
  }

  return {
    get root() { return root; },
    async append(record) {
      const safe = safeRecord(record);
      if (!safe) throw io();
      return logLock(() => {
        try {
          rotateIfNeeded();
          appendFileSync(logPath, JSON.stringify(safe) + '\n', { mode: 0o600 });
          const fd = openSync(logPath,'r');
          try { fsyncSync(fd); } finally { closeSync(fd); }
          return safe;
        } catch { throw io(); }
      });
    },
    async recent(limit = 10) {
      const text = readText(logPath) ?? '';
      return parseRecords(text).slice(-Math.max(1, Math.min(50, limit))).reverse();
    },
    async latest(since) {
      const current = readNotify();
      if (since !== null && since >= current.seq) return { seq: current.seq, event: null };
      return { seq: current.seq, event: current.event };
    },
    async publish(event) {
      return notifyLock(async () => {
        const current = readNotify();
        const next = { seq: current.seq + 1, ts: new Date().toISOString(), event };
        await atomicWrite(notifyPath, JSON.stringify(next) + '\n', {});
        return next;
      });
    },
  };
}
