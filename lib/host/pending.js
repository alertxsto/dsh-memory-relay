import { lstatSync, readdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { validateText } from '../core/engine.js'
import { MemoryError } from '../core/errors.js'
import {
  checkPendingId, checkSignal, createPendingStorage, makeMemoryRecord, makeSkillRecord,
  MAX_PENDING_COUNT, MAX_SKILL_MD_BYTES, MAX_SKILL_SUPPORT_BYTES, MAX_SKILL_SUPPORT_FILES,
  pendingIO, pendingSummary,
} from '../core/pending.js'
import { hash, readPrivateText } from '../core/store.js'

class QueueConflict extends MemoryError {
  constructor(message, details) { super('memory/conflict', message, details) }
}

class SkillConflict extends MemoryError {
  constructor(message, details) { super('skill/conflict', message, details) }
}

class SkillDisabled extends SkillConflict {}

class SkillUnavailable extends MemoryError {
  constructor() { super('memory/unavailable', 'Skill proposals are unavailable.') }
}

const conflict = () => new QueueConflict('Memory changed. Refresh before deciding on this proposal.')
const disabled = () => new QueueConflict('This memory target is disabled. The proposal was not applied.')
const reconciled = () => new QueueConflict('This proposal is already applied. Dismiss it without replaying.', { alreadyApplied: true })
const skillConflict = (message = 'Skill changed. Refresh before deciding on this proposal.') => new SkillConflict(message)
const skillDisabled = () => new SkillDisabled('Skill proposals are disabled. The proposal was not applied.')
const skillReconciled = () => new SkillConflict('This skill proposal is already applied. Dismiss it without replaying.', { alreadyApplied: true })
const skillUnavailable = () => new SkillUnavailable()
const notFound = () => new MemoryError('memory/pending-not-found', 'The pending change was not found.')
const invalid = () => new MemoryError('memory/invalid-request', 'Invalid pending change request.')
const queueFull = () => new MemoryError('memory/queue-full', 'The pending memory queue is full.')

const messages = new Map([
  ['memory/overflow', 'The proposed memory exceeds its current character limit.'],
  ['memory/blocked', 'The proposed memory was blocked by the current security scanner.'],
  ['memory/invalid-entry', 'The proposed memory contains an invalid entry.'],
  ['memory/invalid-request', 'Invalid pending change request.'],
  ['memory/review-disabled', 'Review is no longer available.'],
  ['memory/invalid-config', 'The current memory configuration is invalid.'],
  ['memory/queue-full', 'The pending memory queue is full.'],
  ['memory/unavailable', 'The pending memory queue is unavailable.'],
  ['memory/pending-not-found', 'The pending change was not found.'],
  ['skill/proposal-limit', 'Review may stage at most two skill proposals.'],
])

function safeError(error) {
  if (error?.name === 'AbortError') return new DOMException('Pending memory operation canceled.', 'AbortError')
  if (!(error instanceof MemoryError)) return pendingIO()
  if (error instanceof QueueConflict || error instanceof SkillConflict || error instanceof SkillUnavailable) return error
  if (error.code === 'memory/disabled') return disabled()
  if (error.code === 'memory/conflict') return conflict()
  if (error.code === 'skill/conflict') return skillConflict()
  if (error.code === 'skill/invalid') return new MemoryError('memory/invalid-request', 'Invalid pending skill change.')
  return messages.has(error.code) ? new MemoryError(error.code, messages.get(error.code)) : pendingIO()
}

async function announce(callback, summary) {
  try { await callback?.({ ...summary }) } catch { /* A notification cannot roll back or retry a write. */ }
}

const hashPattern = /^[a-f0-9]{64}$/

/**
 * A staged skill proposal notifies the owner unless a review staged it; review
 * proposals are reported through the review record instead.
 * @param {{source?: string}|null|undefined} summary - pending summary
 * @returns {boolean} whether the staged proposal should publish a notification
 */
export function shouldAnnounceStaged(summary) {
  return summary?.source !== 'review'
}

/** Owner-independent approval queue. Only its caller can expose owner routes. */
export function createPending({ store, getConfig, onApplied, onStaged, skillsRoot, skills, checkSkillScope }) {
  const queue = createPendingStorage(store.root)
  const protect = async (work) => {
    try { return await queue.run(work) } catch (error) { throw safeError(error) }
  }

  function requireItem(id) {
    const item = queue.read(id)
    if (!item) throw notFound()
    return item
  }

  function checkPolicy(record, config) {
    const { target, after } = record
    if (config.enabled !== true || config[target + 'Enabled'] !== true) throw disabled()
    const checked = validateText(after.text, config[target + 'CharLimit'], { scan: config.securityScan })
    if (checked.text !== after.text) throw invalid()
  }

  function observedState(record) {
    const current = queue.currentRevision(record.target)
    if (current === record.after.revision) return 'alreadyApplied'
    return current === record.before.revision ? 'pending' : 'conflict'
  }

  function alreadyApplied(record) {
    try { return observedState(record) === 'alreadyApplied' } catch { return false }
  }

  // --- Skill proposals -----------------------------------------------------

  function skillService() {
    if (typeof skillsRoot !== 'string' || skillsRoot.length === 0 || skillsRoot.length > 4096
      || skillsRoot.includes('\0') || !isAbsolute(skillsRoot)) throw skillUnavailable()
    if (skills === null || typeof skills !== 'object'
      || typeof skills.createSkill !== 'function' || typeof skills.updateSkill !== 'function'
      || typeof skills.readSkillFile !== 'function' || typeof skills.validateSkillTree !== 'function') {
      throw skillUnavailable()
    }
    return { root: skillsRoot, module: skills }
  }

  function checkSkillPolicy(config) {
    // Skill proposals are independent of the memory approval toggle, but an
    // owner opt-out or a disabled plugin disables approval, never inspection.
    if (!config || config.enabled === false || config.reviewSkillsEnabled === false) throw skillDisabled()
  }

  function skillDocs(record) {
    const files = record.skill.files
    if (record.skill.action === 'update') return [{ path: 'SKILL.md', content: files[0].afterText }]
    return files.map((file) => ({ path: file.path, content: file.afterText }))
  }

  function validateProposal(service, name, docs) {
    const result = service.module.validateSkillTree({ name, docs })
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      Promise.resolve(result).catch(() => {})
      throw invalid()
    }
  }

  function readCurrent(service, name) {
    let current
    try {
      current = service.module.readSkillFile({ root: service.root, name })
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      throw skillConflict()
    }
    if (current !== null && typeof current === 'object' && typeof current.then === 'function') {
      Promise.resolve(current).catch(() => {})
      throw invalid()
    }
    if (!current || typeof current !== 'object' || typeof current.text !== 'string'
      || typeof current.hash !== 'string' || !hashPattern.test(current.hash)
      || hash(current.text) !== current.hash) throw skillConflict()
    return current
  }

  function currentLocked(service, text) {
    if (typeof service.module.parseSkillDocument !== 'function') return false
    let parsed
    try {
      parsed = service.module.parseSkillDocument(text)
    } catch {
      throw skillConflict()
    }
    if (parsed !== null && typeof parsed === 'object' && typeof parsed.then === 'function') {
      Promise.resolve(parsed).catch(() => {})
      throw invalid()
    }
    return parsed?.locked === true
  }

  function bundleState(root, name) {
    try {
      return lstatSync(join(root, name))
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw pendingIO()
    }
  }

  function expectedTree(record) {
    const files = new Set(record.skill.files.map((file) => file.path))
    const dirs = new Set()
    for (const file of record.skill.files) {
      const segments = file.path.split('/')
      for (let index = 1; index < segments.length; index++) dirs.add(segments.slice(0, index).join('/'))
    }
    return { files, dirs }
  }

  function actualTree(root, name) {
    const bundle = join(root, name)
    const files = new Map()
    const dirs = new Set()
    const walk = (directory, prefix, depth) => {
      if (depth > 4 || files.size + dirs.size > 32) throw pendingIO()
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const rel = prefix ? prefix + '/' + entry.name : entry.name
        const path = join(directory, entry.name)
        if (entry.isSymbolicLink()) throw pendingIO()
        if (entry.isDirectory()) {
          dirs.add(rel)
          walk(path, rel, depth + 1)
        } else if (entry.isFile()) {
          files.set(rel, path)
        } else {
          throw pendingIO()
        }
      }
    }
    walk(bundle, '', 0)
    return { files, dirs }
  }

  function sameMembers(actual, expected) {
    return actual.size === expected.size && [...expected].every((member) => actual.has(member))
  }

  function recordedFileMatches(file, path) {
    const maxBytes = file.path === 'SKILL.md' ? MAX_SKILL_MD_BYTES : MAX_SKILL_SUPPORT_BYTES
    const text = readPrivateText(path, maxBytes, { absent: true })
    return text !== null && text === file.afterText && hash(text) === file.afterHash
  }

  function readTreeMatches(record, service) {
    const tree = service.module.readSkillTree({ root: service.root, name: record.skill.name })
    if (tree !== null && typeof tree === 'object' && typeof tree.then === 'function') return false
    if (!tree || !Array.isArray(tree.files) || tree.files.length !== record.skill.files.length) return false
    const byPath = new Map()
    for (const item of tree.files) {
      if (!item || typeof item !== 'object' || typeof item.path !== 'string') return false
      byPath.set(item.path, item)
    }
    return record.skill.files.every((file) => {
      const item = byPath.get(file.path)
      return item !== undefined && item.text === file.afterText && item.hash === file.afterHash
    })
  }

  function createTreeMatches(record, service) {
    try {
      if (typeof service.module.readSkillTree === 'function') return readTreeMatches(record, service)
      const expected = expectedTree(record)
      const actual = actualTree(service.root, record.skill.name)
      if (!sameMembers(new Set(actual.files.keys()), expected.files)) return false
      if (!sameMembers(actual.dirs, expected.dirs)) return false
      return record.skill.files.every((file) => recordedFileMatches(file, actual.files.get(file.path)))
    } catch {
      return false
    }
  }

  function observedSkillState(record, service) {
    validateProposal(service, record.skill.name, skillDocs(record))
    if (record.skill.action === 'create') {
      const stat = bundleState(service.root, record.skill.name)
      if (stat === null) return 'pending'
      if (!stat.isDirectory() || stat.isSymbolicLink()) return 'conflict'
      return createTreeMatches(record, service) ? 'alreadyApplied' : 'conflict'
    }
    const current = readCurrent(service, record.skill.name)
    const { beforeHash, afterHash } = record.skill.files[0]
    if (current.hash === afterHash) return 'alreadyApplied'
    if (current.hash !== beforeHash) return 'conflict'
    if (currentLocked(service, current.text)) return 'conflict'
    return 'pending'
  }

  function skillAlreadyApplied(record) {
    try { return observedSkillState(record, skillService()) === 'alreadyApplied' } catch { return false }
  }

  function authoredDocs(action, authored) {
    if (authored === null || typeof authored !== 'object' || Array.isArray(authored)) throw invalid()
    const keys = Object.keys(authored)
    if (!keys.includes('content') || keys.some((key) => key !== 'content' && key !== 'files')) throw invalid()
    if (typeof authored.content !== 'string' || !authored.content.isWellFormed() || authored.content.length === 0) {
      throw invalid()
    }
    const docs = [{ path: 'SKILL.md', content: authored.content }]
    const files = authored.files
    if (action !== 'create') {
      if (files !== undefined && files !== null) throw invalid()
      return docs
    }
    if (files === undefined || files === null) return docs
    if (!Array.isArray(files) || files.length > MAX_SKILL_SUPPORT_FILES) throw invalid()
    const seen = new Set(['SKILL.md'])
    for (const file of files) {
      if (file === null || typeof file !== 'object' || Array.isArray(file)
        || Object.keys(file).length !== 2 || !Object.hasOwn(file, 'path') || !Object.hasOwn(file, 'content')) {
        throw invalid()
      }
      if (typeof file.path !== 'string' || !file.path.isWellFormed()
        || typeof file.content !== 'string' || !file.content.isWellFormed() || file.content.length === 0) {
        throw invalid()
      }
      if (seen.has(file.path)) throw invalid()
      seen.add(file.path)
      docs.push({ path: file.path, content: file.content })
    }
    return docs
  }

  const verifyScope = (record, signal) => checkSkillScope?.({
    action: record.skill.action, name: record.skill.name, originCwd: record.skill.originCwd,
    sessionId: record.sessionId, signal,
  })

  async function skillDetail(record, approval) {
    const files = record.skill.files.map((file) => ({
      path: file.path, beforeHash: file.beforeHash, beforeText: file.beforeText,
      afterHash: file.afterHash, afterText: file.afterText,
    }))
    // Never render the stored originating cwd; it is approval-only provenance.
    const base = {
      ...pendingSummary(record), sessionId: record.sessionId,
      skill: { action: record.skill.action, name: record.skill.name, files },
    }
    let state
    let error
    try {
      state = observedSkillState(record, skillService())
      if (state === 'pending' && approval !== 'pending') state = 'conflict'
      if (state === 'pending') {
        checkSkillPolicy(getConfig())
        await verifyScope(record)
      }
    } catch (failure) {
      const safe = safeError(failure)
      state = failure?.code === 'skill/conflict' && !(failure instanceof SkillDisabled) ? 'conflict' : 'unavailable'
      error = { code: safe.code, message: safe.message }
    }
    return { ...base, state, alreadyApplied: state === 'alreadyApplied', ...(error ? { error } : {}) }
  }

  async function approveSkill(record, raw, id, signal) {
    const service = skillService()
    const check = () => {
      checkSignal(signal)
      // Reconciliation wins over a later opt-out: no write occurs, and the
      // owner must be able to dismiss an already-published proposal.
      const state = observedSkillState(record, service)
      if (state === 'alreadyApplied') throw skillReconciled()
      if (state === 'conflict') throw skillConflict()
      checkSkillPolicy(getConfig())
    }
    check()
    await verifyScope(record, signal)
    check()
    const file = record.skill.files[0]
    try {
      if (record.skill.action === 'create') {
        await service.module.createSkill(
          { root: service.root, name: record.skill.name, docs: skillDocs(record) },
          { signal, beforePublish() { check(); raw = queue.beginApproval(id, raw, record) } },
        )
      } else {
        await service.module.updateSkill(
          { root: service.root, name: record.skill.name, beforeHash: file.beforeHash, text: file.afterText },
          { signal, beforePublish() { check(); raw = queue.beginApproval(id, raw, record) } },
        )
      }
    } catch (failure) {
      // Includes an uncertain post-publication error. Never replay; only an
      // exact recorded after tree may be reported as already applied.
      if (failure?.name === 'AbortError') throw failure
      if (skillAlreadyApplied(record)) throw skillReconciled()
      throw failure
    }
    let cleanupPending = false
    try { queue.remove(id, raw) } catch { cleanupPending = true }
    return {
      id, action: 'approve', applied: true,
      alreadyApplied: cleanupPending && skillAlreadyApplied(record), cleanupPending,
    }
  }

  return {
    async stageMemory({ target, before, batch, source = 'tool', sessionId, signal, guard } = {}) {
      const summary = await protect(async () => {
        checkSignal(signal)
        if (guard !== undefined && typeof guard !== 'function') throw invalid()
        // Keep a single validated snapshot even if a caller mutates its input
        // during the async temp write. Token collisions only change the ID/time.
        const record = makeMemoryRecord({ target, before, batch, source, sessionId })
        const check = () => {
          checkSignal(signal)
          const result = guard?.()
          if (result && typeof result.then === 'function') {
            Promise.resolve(result).catch(() => {})
            throw invalid()
          }
          checkSignal(signal)
          const config = getConfig()
          checkPolicy(record, config)
          if (queue.currentRevision(target) !== record.before.revision) throw conflict()
          if (!Number.isSafeInteger(config.maxPending) || config.maxPending < 1 || config.maxPending > MAX_PENDING_COUNT) throw invalid()
          if (queue.count() >= config.maxPending) throw queueFull()
        }
        check()
        return pendingSummary(await queue.stage(record, { signal, beforePublish: check }))
      })
      await announce(onStaged, summary)
      return summary
    },

    async stageSkill({ action, name, originCwd, authored, before, sessionId, source, signal, guard, skipNoop = false } = {}) {
      const summary = await protect(async () => {
        checkSignal(signal)
        if (guard !== undefined && typeof guard !== 'function') throw invalid()
        if (action !== 'create' && action !== 'update') throw invalid()
        const service = skillService()
        checkSkillPolicy(getConfig())
        const docs = authoredDocs(action, authored)
        validateProposal(service, name, docs)
        let snapshot = null
        if (action === 'update') {
          const current = readCurrent(service, name)
          if (before !== undefined) {
            if (before === null || typeof before !== 'object' || typeof before.text !== 'string'
              || before.hash !== current.hash || before.text !== current.text) throw skillConflict()
          }
          if (currentLocked(service, current.text)) throw skillConflict('Locked skills cannot be updated.')
          if (skipNoop && current.text === docs[0].content) {
            await verifyScope({skill:{action,name,originCwd},sessionId}, signal)
            checkSignal(signal)
            return null
          }
          snapshot = { text: current.text, hash: current.hash }
        }
        const record = makeSkillRecord({ action, name, originCwd, docs, before: snapshot, source, sessionId })
        await verifyScope(record, signal)
        if (skipNoop) {
          checkSignal(signal)
          const duplicate = queue.list().some(item => {
            if (item.kind !== 'skill' || item.name !== name) return false
            const queued = queue.read(item.id)
            const prior = queued?.record
            return queued?.approval === 'pending' && prior.sessionId === sessionId
              && prior.skill.action === action && prior.skill.originCwd === originCwd
              && prior.skill.files.length === record.skill.files.length
              && prior.skill.files.every(file => record.skill.files.some(next =>
                file.path === next.path && file.beforeHash === next.beforeHash && file.afterHash === next.afterHash))
          })
          if (duplicate) return null
        }
        const check = () => {
          checkSignal(signal)
          const result = guard?.()
          if (result && typeof result.then === 'function') {
            Promise.resolve(result).catch(() => {})
            throw invalid()
          }
          checkSignal(signal)
          const config = getConfig()
          checkSkillPolicy(config)
          if (!Number.isSafeInteger(config.maxPending) || config.maxPending < 1 || config.maxPending > MAX_PENDING_COUNT) throw invalid()
          if (queue.count() >= config.maxPending) throw queueFull()
          const live = skillService()
          validateProposal(live, name, docs)
          if (action === 'update') {
            const current = readCurrent(live, name)
            if (current.hash === record.skill.files[0].afterHash) throw skillConflict()
            if (current.hash !== record.skill.files[0].beforeHash) throw skillConflict()
          } else if (bundleState(live.root, name) !== null) {
            throw skillConflict('A skill with this name already exists.')
          }
        }
        check()
        return pendingSummary(await queue.stage(record, { signal, beforePublish: check }))
      })
      if (summary) await announce(onStaged, summary)
      return summary
    },

    list: () => protect(() => queue.list()),

    detail: (id) => protect(() => {
      const { record, approval } = requireItem(checkPendingId(id))
      if (record.kind === 'skill') return skillDetail(record, approval)
      let state
      let error
      try {
        state = observedState(record)
        if (state === 'pending' && approval !== 'pending') state = 'conflict'
        if (state === 'pending') checkPolicy(record, getConfig())
      } catch (failure) {
        const safe = safeError(failure)
        state = 'unavailable'
        error = { code: safe.code, message: safe.message }
      }
      return {
        ...pendingSummary(record), sessionId: record.sessionId, before: { ...record.before }, after: { ...record.after },
        state, alreadyApplied: state === 'alreadyApplied', ...(error ? { error } : {}),
      }
    }),

    async decide(id, action, signal) {
      const { result, notify } = await protect(async () => {
        checkPendingId(id)
        if (action !== 'approve' && action !== 'reject') throw invalid()
        checkSignal(signal)
        let item
        try {
          item = requireItem(id)
        } catch (error) {
          if (action !== 'reject' || error?.code !== 'memory/io') throw error
          queue.quarantine(id)
          return { result: { id, action, applied: false, alreadyApplied: false, dismissed: true } }
        }
        const { record, approval } = item
        let { raw } = item
        if (action === 'reject') {
          const wasApplied = record.kind === 'skill' ? skillAlreadyApplied(record) : alreadyApplied(record)
          checkSignal(signal)
          queue.remove(id, raw)
          return { result: { id, action, applied: false, alreadyApplied: wasApplied, dismissed: wasApplied } }
        }
        if (approval !== 'pending') {
          if (record.kind === 'skill') throw skillAlreadyApplied(record) ? skillReconciled() : skillConflict()
          throw alreadyApplied(record) ? reconciled() : conflict()
        }
        if (record.kind === 'skill') {
          return { result: await approveSkill(record, raw, id, signal), notify: pendingSummary(record) }
        }

        const check = () => {
          checkSignal(signal)
          const state = observedState(record)
          if (state === 'alreadyApplied') throw reconciled()
          if (state === 'conflict') throw conflict()
          checkPolicy(record, getConfig())
        }
        check()
        try {
          // FileStore takes the per-target lock, verifies the exact raw before
          // revision, then revalidates live policy immediately before rename.
          // Record validation guarantees canonicalization is byte-preserving.
          await store.commit(record.target, record.after.text, record.before.revision, {
            signal,
            beforePublish() {
              check()
              raw = queue.beginApproval(id, raw, record)
            },
          })
        } catch (failure) {
          // Includes an uncertain post-rename failure. Never retry a commit;
          // only an exact after revision may be shown as already applied.
          if (alreadyApplied(record)) throw reconciled()
          throw failure
        }
        let cleanupPending = false
        try { queue.remove(id, raw) } catch { cleanupPending = true }
        return {
          result: { id, action, applied: true, alreadyApplied: cleanupPending && alreadyApplied(record), cleanupPending },
          notify: pendingSummary(record),
        }
      })
      if (notify) await announce(onApplied, notify)
      return result
    },
  }

}
