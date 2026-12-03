/**
 * Bounded review digest for opt-in memory review (PLAN.md §§10.5, 11.1–11.2).
 *
 * Pure module: no DSH imports and no I/O. Callers replay plain event-like
 * objects `{ seq, type, data }` from a live session log; message text is always
 * untrusted data, and only trusted event metadata selects a speaker.
 *
 * Tool calls/results, reasoning, attachments, non-text blocks, developer/system
 * text, synthetic user-role context and interrupted assistant messages never
 * enter a digest.
 */
import { redactText as baseRedactText } from './redact.js'

/** Number of completed eligible turns kept per session. */
export const MAX_ELIGIBLE_TURNS = 5

/** Default digest bounds, matching the review configuration defaults. */
export const DEFAULT_LIMITS = Object.freeze({
  maxTranscriptChars: 24000,
  minChars: 120,
  olderMessageChars: 800,
  latestMessageChars: 4000,
})

const codePoints = value => {
  let count = 0
  for (const _ of value) count++
  return count
}

const clip = (value, maximum) => {
  if (maximum <= 0) return ''
  if (value.length <= maximum) return value
  let result = ''
  let count = 0
  for (const character of value) {
    if (count >= maximum) break
    result += character
    count++
  }
  return result
}

const isNonNegativeInteger = value => Number.isSafeInteger(value) && value >= 0

function normalizeLimits(limits) {
  const source = limits !== null && typeof limits === 'object' ? limits : {}
  const read = (key, fallback) => (isNonNegativeInteger(source[key]) ? source[key] : fallback)
  return Object.freeze({
    maxTranscriptChars: read('maxTranscriptChars', DEFAULT_LIMITS.maxTranscriptChars),
    minChars: read('minChars', DEFAULT_LIMITS.minChars),
    olderMessageChars: read('olderMessageChars', DEFAULT_LIMITS.olderMessageChars),
    latestMessageChars: read('latestMessageChars', DEFAULT_LIMITS.latestMessageChars),
  })
}

// The sibling redactor already covers the shared credential vocabulary; these
// local extensions only widen it (quoted assignments and PGP blocks) so the two
// stay behaviourally consistent for every shape the sibling already handles.
const PGP_PRIVATE_KEY = /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]{0,6000}?-----END PGP PRIVATE KEY BLOCK-----/g
const QUOTED_ASSIGNMENT = /(?<![\w-])(?:["'])?(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|bearer)(?:["'])?\s*[:=]\s*(?:"[^"\r\n]{1,400}"|'[^'\r\n]{1,400}'|`[^`\r\n]{1,400}`)/gi
// Slack tokens outside the sibling's fixed xox[baprs] set still share the family.
const EXTENDED_TOKEN = /\bxox[a-z]{1,2}-[A-Za-z0-9-]{10,256}/g

/**
 * Remove private-key blocks, known token prefixes, authorization/cookie
 * values, and password/secret/api_key/bearer assignments while preserving
 * ordinary prose (including non-English text and emoji).
 *
 * @param {unknown} text - candidate outbound text.
 * @returns {string} redacted text; '' for non-strings.
 */
export function redactText(text) {
  if (typeof text !== 'string') return ''
  return baseRedactText(text)
    .replace(PGP_PRIVATE_KEY, '[redacted private key]')
    .replace(EXTENDED_TOKEN, '[redacted credential]')
    .replace(QUOTED_ASSIGNMENT, '[redacted secret]')
}

/** Concatenate only text blocks; everything else in a message is ignored. */
function textBlocks(message) {
  if (message === null || typeof message !== 'object') return ''
  const content = message.content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    if (block.text.trim().length === 0) continue
    parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * True only for a `turn/end` whose reason is the completed kind. The caller is
 * responsible for matching the turn number against the open turn.
 *
 * @param {unknown} event - candidate session event.
 * @returns {boolean}
 */
export function isEligibleTurnEnd(event) {
  if (event === null || typeof event !== 'object') return false
  if (event.type !== 'turn/end') return false
  const data = event.data
  return data !== null && typeof data === 'object'
    && data.reason !== null && typeof data.reason === 'object'
    && data.reason.kind === 'completed'
}

/**
 * Create the per-session bounded collector for completed, human-anchored turns.
 *
 * @param {{sessionId: string, firstLiveSeq?: number, limits?: object}} options
 * @returns {{onEvent(event: object): number|undefined, turns(): Array<{turn: number, human: string[], assistant: string[]}>, discard(): void}}
 */
export function createTurnCollector({ sessionId, firstLiveSeq = 0, limits = {} } = {}) {
  const bounds = normalizeLimits(limits)
  const liveFrom = isNonNegativeInteger(firstLiveSeq) ? firstLiveSeq : 0
  const eligible = []
  let current = null
  let discarded = false

  function onEvent(event) {
    if (discarded) return
    if (event === null || typeof event !== 'object') return
    if (!Number.isSafeInteger(event.seq) || event.seq < liveFrom) return
    const data = event.data
    if (data === null || typeof data !== 'object') return

    switch (event.type) {
      case 'turn/start': {
        if (!Number.isSafeInteger(data.turn)) return
        current = { turn: data.turn, human: [], assistant: [] }
        return
      }
      case 'user/message': {
        if (current === null) return
        const message = data.message !== null && typeof data.message === 'object' ? data.message : data
        const source = data.source ?? message.source
        if (source === null || typeof source !== 'object' || source.kind !== 'user') return
        const text = textBlocks(message)
        if (text.length > 0) current.human.push(text)
        return
      }
      case 'assistant/message': {
        if (current === null) return
        const message = data.message !== null && typeof data.message === 'object' ? data.message : data
        // The runtime marks interruption on the event data; tolerate the nested
        // message marker as well so neither shape can admit partial output.
        if (message.interrupted === true || data.interrupted === true) return
        const text = textBlocks(message)
        if (text.length > 0) current.assistant.push(text)
        return
      }
      case 'turn/end': {
        if (current === null) return
        const closing = current
        current = null
        if (closing.turn !== data.turn) return
        if (!isEligibleTurnEnd(event)) return
        if (closing.human.length === 0) return
        eligible.push(closing)
        if (eligible.length > MAX_ELIGIBLE_TURNS) {
          eligible.splice(0, eligible.length - MAX_ELIGIBLE_TURNS)
        }
        return closing.turn
      }
      default:
        return
    }
  }

  function turns() {
    return eligible.map(turn => ({
      turn: turn.turn,
      human: turn.human.slice(),
      assistant: turn.assistant.slice(),
    }))
  }

  function discard() {
    discarded = true
    current = null
    eligible.length = 0
  }

  const collector = { onEvent, turns, discard }
  // buildDigest needs the same bounds, but they are not part of the public API.
  Object.defineProperty(collector, 'limits', { value: bounds })
  return collector
}

function encodeRecords(records) {
  // '<' could terminate a host-supplied digest frame or forge another block;
  // escaping it inside JSON string values keeps payload framing unforgeable.
  return JSON.stringify(records.map(record => ({ speaker: record.speaker, text: record.text })))
    .replaceAll('<', '\\u003c')
}

/**
 * Build the bounded, redacted digest for the newest eligible turn (plus up to
 * four older eligible turns unless `latest` is false).
 *
 * @param collector - value returned by {@link createTurnCollector}.
 * @param {{latest?: boolean}} options - latest=false restricts the digest to
 *   the newest eligible turn.
 * @returns {{text: string|null, records: Array<{speaker: string, text: string}>, totalChars: number}}
 */
export function buildDigest(collector, { latest = true } = {}) {
  const none = () => ({ text: null, records: [], totalChars: 0 })
  const turns = collector !== null && typeof collector === 'object' && typeof collector.turns === 'function'
    ? collector.turns()
    : []
  if (!Array.isArray(turns) || turns.length === 0) return none()

  const limits = collector !== null && typeof collector === 'object' && collector.limits !== null && typeof collector.limits === 'object'
    ? normalizeLimits(collector.limits)
    : DEFAULT_LIMITS

  const selected = (latest ? turns.slice(-MAX_ELIGIBLE_TURNS) : turns.slice(-1))
    .filter(turn => turn !== null && typeof turn === 'object')
  if (selected.length === 0) return none()

  const newest = selected[selected.length - 1]
  const newestHuman = Array.isArray(newest.human) ? newest.human : []
  if (!newestHuman.some(text => typeof text === 'string' && text.length > 0)) return none()

  const records = []
  const latestHumanRecords = new Set()
  for (let index = 0; index < selected.length; index++) {
    const turn = selected[index]
    const isLatest = index === selected.length - 1
    const cap = isLatest ? limits.latestMessageChars : limits.olderMessageChars
    const humans = Array.isArray(turn.human) ? turn.human : []
    const assistants = Array.isArray(turn.assistant) ? turn.assistant : []
    for (const value of humans) {
      if (typeof value !== 'string') continue
      const text = clip(redactText(value), cap)
      if (text.length === 0) continue
      const record = { speaker: 'user', text }
      if (isLatest) latestHumanRecords.add(record)
      records.push(record)
    }
    for (const value of assistants) {
      if (typeof value !== 'string') continue
      const text = clip(redactText(value), cap)
      if (text.length === 0) continue
      records.push({ speaker: 'assistant', text })
    }
  }
  if (latestHumanRecords.size === 0) return none()

  // Drop the oldest records first, but never the latest-turn human evidence.
  let encoded = encodeRecords(records)
  while (codePoints(encoded) > limits.maxTranscriptChars) {
    const dropAt = records.findIndex(record => !latestHumanRecords.has(record))
    if (dropAt < 0) return none()
    records.splice(dropAt, 1)
    encoded = encodeRecords(records)
  }

  const totalChars = records.reduce((sum, record) => sum + codePoints(record.text), 0)
  if (totalChars < limits.minChars) return none()
  return { text: encoded, records, totalChars }
}
