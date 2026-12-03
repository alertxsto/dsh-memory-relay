import { MemoryError } from './errors.js'
import { normalizeStructuralText, validateEntry, validateFragment } from './security.js'

export const TARGETS = Object.freeze(['memory', 'user'])

const MAX_OPERATIONS = 20
const MAX_CONTENT_CHARS = 4000
const MAX_SELECTOR_CHARS = 2000
const MAX_HINTS = 5
const MAX_HINT_CHARS = 2000

const OP_FIELDS = new Map([
  ['add', ['action', 'content']],
  ['patch', ['action', 'old_text', 'content']],
  ['remove', ['action', 'old_text']],
])

function invalidRequest(message) {
  return new MemoryError('memory/invalid-request', message)
}

function validLimit(limit) {
  return Number.isSafeInteger(limit) && limit > 0
}

export function canonicalText(entries) {
  return entries.length ? entries.join('\n§\n') + '\n' : ''
}

export function usageFor(text, limit) {
  const chars = text.length
  return { chars, limit, percent: limit > 0 ? Math.floor(chars / limit * 100) : 0 }
}

export function parseEntries(text, { scan = true } = {}) {
  const normalized = normalizeStructuralText(text, { allowDelimiter: true })
  const entries = []
  // Match lone delimiter lines. Checking the whole string first ensures
  // trimming never conceals structural errors.
  for (const part of normalized.split(/^§$/m)) {
    if (part.trim()) entries.push(validateEntry(part, { scan }))
  }
  return entries
}

export function validateText(text, limit, { scan = true } = {}) {
  if (!validLimit(limit)) throw invalidRequest('Memory capacity must be a positive integer.')
  const entries = parseEntries(text, { scan })
  const canonical = canonicalText(entries)
  const usage = usageFor(canonical, limit)
  if (usage.chars > limit) {
    throw new MemoryError('memory/overflow', 'The memory text exceeds its character limit.', {
      usage,
      overflow_chars: usage.chars - limit,
    })
  }
  return { entries, text: canonical, usage }
}

function sameEntries(left, right) {
  return left.length === right.length && left.every((entry, index) => entry === right[index])
}

function readOperation(operation) {
  if (operation === null || typeof operation !== 'object') {
    throw invalidRequest('Each operation must be an object.')
  }
  const prototype = Object.getPrototypeOf(operation)
  if (prototype !== null && prototype !== Object.prototype) {
    throw invalidRequest('Each operation must be a plain object.')
  }
  const fields = Object.hasOwn(operation, 'action') && OP_FIELDS.get(operation.action)
  if (!fields) throw invalidRequest('Operation action must be add, patch, or remove.')
  const ownKeys = Reflect.ownKeys(operation)
  if (ownKeys.length !== fields.length || !fields.every(key => Object.hasOwn(operation, key))) {
    throw invalidRequest('An operation must contain only the fields for its action; the target is set on the batch.')
  }
  for (const field of fields.slice(1)) {
    const limit = field === 'content' ? MAX_CONTENT_CHARS : MAX_SELECTOR_CHARS
    const value = operation[field]
    if (typeof value !== 'string' || value.length > limit) {
      throw invalidRequest(field === 'content'
        ? 'Operation content must be text of at most 4,000 characters.'
        : 'Operation old_text must be text of at most 2,000 characters.')
    }
  }
  return operation
}

function boundedHints(entries) {
  let chars = 0
  const hints = []
  for (const entry of entries) {
    if (chars + entry.length > MAX_HINT_CHARS) continue
    hints.push(entry)
    chars += entry.length
    if (hints.length === MAX_HINTS) break
  }
  return hints
}

function closestEntries(entries, selector) {
  // Order by shared words; stable ties retain the original store order. Only
  // the pre-batch snapshot is eligible for hints, not newly proposed text.
  const words = value => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const sought = new Set(words(selector))
  const ranked = entries.filter(entry => entry.length <= MAX_HINT_CHARS).map(entry => ({
    entry,
    score: [...new Set(words(entry))].filter(word => sought.has(word)).length,
  }))
  ranked.sort((a, b) => b.score - a.score)
  return boundedHints(ranked.map(({ entry }) => entry))
}

function findEntry(entries, selector, currentEntries) {
  const exact = entries.indexOf(selector)
  if (exact !== -1 && entries.lastIndexOf(selector) === exact) return [exact, 0]

  const candidates = []
  for (let index = 0; index < entries.length; index++) {
    const offset = entries[index].indexOf(selector)
    if (offset !== -1) candidates.push([index, offset])
  }
  if (candidates.length === 0) {
    throw new MemoryError('memory/not-found', 'No entry matches old_text. Use a unique substring from a current entry.', {
      closest_entries: closestEntries(currentEntries, selector),
    })
  }
  if (candidates.length > 1) {
    const safeEntries = new Set(currentEntries)
    const matches = candidates.map(([index]) => entries[index]).filter(entry => safeEntries.has(entry))
    throw new MemoryError('memory/ambiguous', 'Multiple entries match old_text. Use a longer unique substring.', {
      closest_entries: boundedHints(matches),
    })
  }
  return candidates[0]
}

function overflow(target, usage, proposedChars) {
  const label = target === 'memory' ? 'Memory' : 'User profile'
  const over = proposedChars - usage.limit
  const number = value => value.toLocaleString('en-US')
  const message = label + ' at ' + number(usage.chars) + '/' + number(usage.limit)
    + ' chars; this batch would use ' + number(proposedChars) + ' chars (' + number(over) + ' over the limit).'
    + " Retry as ONE 'operations' batch that removes or shortens stale entries from current_entries below to free at least "
    + number(over) + ' chars. The limit is checked only on the batch result.'
  return new MemoryError('memory/overflow', message, { overflow_chars: over })
}

export function applyOperations(snapshot, operations, { scan = true } = {}) {
  const target = TARGETS.includes(snapshot?.target) ? snapshot.target : null
  const limit = validLimit(snapshot?.limit) ? snapshot.limit : 0
  let before
  try {
    if (!target) throw invalidRequest('Memory target must be memory or user.')
    if (!limit) throw invalidRequest('Memory capacity must be a positive integer.')

    const currentEntries = parseEntries(snapshot.text, { scan })
    if (!Array.isArray(snapshot.entries) || !sameEntries(currentEntries, snapshot.entries)) {
      throw invalidRequest('Memory snapshot entries do not match its text.')
    }
    before = {
      entries: currentEntries,
      text: snapshot.text,
      usage: usageFor(canonicalText(currentEntries), limit),
    }
    if (!Array.isArray(operations) || operations.length > MAX_OPERATIONS) {
      throw invalidRequest('Operations must be an array with at most 20 items.')
    }

    const entries = [...currentEntries]
    let duplicates = 0
    let added = 0
    let patched = 0
    let removed = 0
    for (const raw of operations) {
      const operation = readOperation(raw)
      if (operation.action === 'add') {
        const content = validateEntry(operation.content, { scan })
        if (entries.includes(content)) duplicates++
        else {
          entries.push(content)
          added++
        }
        continue
      }

      // A selector is never stored. Preserve its whitespace for exact matching.
      const selector = normalizeStructuralText(operation.old_text)
      if (selector.length === 0) throw invalidRequest('Operation old_text cannot be empty.')
      const [index, offset] = findEntry(entries, selector, currentEntries)
      if (operation.action === 'remove') {
        entries.splice(index, 1)
        removed++
        continue
      }

      const current = entries[index]
      // Starting at offset + 1 detects even overlapping matches (aa in aaa).
      if (current.indexOf(selector, offset + 1) !== -1) {
        throw new MemoryError('memory/span-ambiguous', 'old_text matches more than one span in the entry. Use a longer unique substring.')
      }
      const replacement = validateFragment(operation.content, { scan })
      const next = validateEntry(current.slice(0, offset) + replacement + current.slice(offset + selector.length), { scan })
      if (next !== current) {
        entries[index] = next
        patched++
      }
    }

    const canonical = canonicalText(entries)
    const usage = usageFor(canonical, limit)
    if (usage.chars > limit) throw overflow(target, before.usage, usage.chars)
    const changed = !sameEntries(entries, currentEntries)
    return { ok: true, target, changed, entries, text: changed ? canonical : before.text, usage, duplicates, added, patched, removed }
  } catch (error) {
    if (!(error instanceof MemoryError)) throw error
    const { entries, text, usage } = before ?? { entries: [], text: '', usage: usageFor('', limit) }
    // Never expose intermediate working entries or the failed candidate.
    const safeError = before
      ? new MemoryError(error.code, error.message, { ...error.details, current_entries: [...entries], usage: { ...usage } })
      : error
    return { ok: false, target, changed: false, entries, text, usage, duplicates: 0, added: 0, patched: 0, removed: 0, error: safeError }
  }
}
