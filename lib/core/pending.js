import { randomBytes } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { canonicalText, parseEntries, TARGETS } from './engine.js'
import { MemoryError } from './errors.js'
import { strictJSON } from './json.js'
import { createLock, hash, MAX_MEMORY_BYTES, privateDirectory, readPrivateText } from './store.js'

export const MAX_PENDING_BYTES = 1024 * 1024
export const MAX_PENDING_COUNT = 200
export const MAX_SKILL_MD_BYTES = 16 * 1024
export const MAX_SKILL_SUPPORT_BYTES = 32 * 1024
export const MAX_SKILL_TREE_BYTES = 128 * 1024
export const MAX_SKILL_SUPPORT_FILES = 3
const MAX_ID_ATTEMPTS = 32
const SKILL_PATH_LENGTH = 1024
const SKILL_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const SKILL_SCRIPT = /\.(?:cjs|mjs|js|jsx|ts|tsx|sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|php|go|rs|exe|dll|so|dylib|bin|com)$/i
const RECORD_FIELDS = ['id', 'kind', 'createdAt', 'source', 'sessionId', 'target', 'summary', 'before', 'after']
const SKILL_RECORD_FIELDS = ['id', 'kind', 'createdAt', 'source', 'sessionId', 'summary', 'skill']
const SKILL_FIELDS = ['action', 'name', 'originCwd', 'files']
const SKILL_FILE_FIELDS = ['path', 'beforeHash', 'beforeText', 'afterHash', 'afterText']
const FILES = new Map([['memory', 'MEMORY.md'], ['user', 'USER.md']])
const locks = new Map()

export const pendingIO = () => new MemoryError('memory/io', 'Could not safely access the pending memory change.')
const invalidRecord = () => new MemoryError('memory/invalid-request', 'Invalid pending memory change.')
const fileChanged = () => new MemoryError('memory/conflict', 'The pending change changed. Refresh before retrying.')

export function checkSignal(signal) {
  if (signal?.aborted) throw new DOMException('Pending memory operation canceled.', 'AbortError')
}

function validId(id) {
  return typeof id === 'string' && id.length === 23 && /^\d{8}T\d{6}Z-[a-f0-9]{6}$/.test(id)
}

export function checkPendingId(id) {
  if (!validId(id)) throw new MemoryError('memory/invalid-request', 'Invalid pending change ID.')
  return id
}

const timestamp = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
const exactKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
const boundedText = (value) => typeof value === 'string' && value.isWellFormed() && Buffer.byteLength(value) <= MAX_MEMORY_BYTES
const revisionMatches = (value, text) => typeof value === 'string' && value.length === 64
  && /^[a-f0-9]{64}$/.test(value) && value === hash(text)
const summaryFor = (count) => count ? count + (count === 1 ? ' entry changed' : ' entries changed') : 'Memory change proposed'
const summaries = new Set(Array.from({ length: 21 }, (_, count) => summaryFor(count)))

function validMemoryRecord(record, id) {
  if (!exactKeys(record, RECORD_FIELDS) || record.id !== id || record.kind !== 'memory') return false
  const { createdAt, source, sessionId, summary, target, before, after } = record
  if (typeof createdAt !== 'string' || createdAt.length !== 24 || !Number.isFinite(Date.parse(createdAt))
    || new Date(createdAt).toISOString() !== createdAt || !id.startsWith(timestamp(createdAt) + '-')) return false
  if ((source !== 'tool' && source !== 'review') || !TARGETS.includes(target) || !summaries.has(summary)
    || typeof sessionId !== 'string' || sessionId.length > 128 || !sessionId.isWellFormed()
    || /[\x00-\x1f\x7f-\x9f]/.test(sessionId)) return false
  if (!exactKeys(before, ['revision', 'text']) || !exactKeys(after, ['revision', 'text', 'entries'])
    || !boundedText(before.text) || !boundedText(after.text)
    || !revisionMatches(before.revision, before.text) || !revisionMatches(after.revision, after.text)
    || before.revision === after.revision || !Array.isArray(after.entries)) return false
  try {
    // Before can contain noncanonical whitespace/CRLF; preserve its exact bytes.
    parseEntries(before.text, { scan: false })
    const entries = parseEntries(after.text, { scan: false })
    return after.text === canonicalText(entries) && entries.length === after.entries.length
      && entries.every((entry, index) => entry === after.entries[index])
  } catch {
    return false
  }
}

const hashMatches = (value, text) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  && value === hash(text)
const validSkillText = (value, maxBytes) => typeof value === 'string' && value.length > 0
  && value.isWellFormed() && Buffer.byteLength(value) <= maxBytes
const validSkillName = (name) => typeof name === 'string' && name.length >= 2 && name.length <= 64
  && SKILL_NAME.test(name)
const skillSummary = (action, name) => action === 'create'
  ? 'Proposed new skill ' + name
  : 'Proposed update to skill ' + name

// The stored origin is opaque provenance used by the host at approval. It must
// never be rendered by list/detail, but a malformed value is still rejected.
function validOriginCwd(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && value.isWellFormed() && isAbsolute(value) && !/[\x00-\x1f\x7f-\x9f]/.test(value)
}

function validSkillPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > SKILL_PATH_LENGTH) return false
  if (path.includes('\\') || path.includes('?') || path.includes('#')) return false
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false
  if (/[\x00-\x1f\x7f-\x9f]/.test(path)) return false
  const segments = path.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.startsWith('.')) return false
  }
  if (SKILL_SCRIPT.test(path)) return false
  return segments
}

function validSkillFilePath(path) {
  if (path === 'SKILL.md') return true
  const segments = validSkillPath(path)
  if (!segments || segments.length < 2 || segments.length > 3) return false
  if (segments[0] !== 'references' && segments[0] !== 'examples') return false
  const base = segments[segments.length - 1]
  return base !== 'SKILL.md' && base.endsWith('.md') && base.length > 3
}

function validSkillRecord(record, id) {
  if (!exactKeys(record, SKILL_RECORD_FIELDS) || record.id !== id || record.kind !== 'skill') return false
  const { createdAt, source, sessionId, summary, skill } = record
  if (typeof createdAt !== 'string' || createdAt.length !== 24 || !Number.isFinite(Date.parse(createdAt))
    || new Date(createdAt).toISOString() !== createdAt || !id.startsWith(timestamp(createdAt) + '-')) return false
  if ((source !== 'tool' && source !== 'review') || typeof sessionId !== 'string' || sessionId.length > 128 || !sessionId.isWellFormed()
    || /[\x00-\x1f\x7f-\x9f]/.test(sessionId)) return false
  if (!exactKeys(skill, SKILL_FIELDS)) return false
  const { action, name, originCwd, files } = skill
  if ((action !== 'create' && action !== 'update') || !validSkillName(name) || !validOriginCwd(originCwd)
    || summary !== skillSummary(action, name)) return false
  if (!Array.isArray(files) || files.length < 1 || files.length > (action === 'create' ? MAX_SKILL_SUPPORT_FILES + 1 : 1)) return false
  const seen = new Set()
  let total = 0
  for (let index = 0; index < files.length; index++) {
    const file = files[index]
    if (!exactKeys(file, SKILL_FILE_FIELDS) || seen.has(file.path) || !validSkillFilePath(file.path)) return false
    if (index === 0 && file.path !== 'SKILL.md') return false
    seen.add(file.path)
    const maxBytes = file.path === 'SKILL.md' ? MAX_SKILL_MD_BYTES : MAX_SKILL_SUPPORT_BYTES
    if (!validSkillText(file.afterText, maxBytes) || !hashMatches(file.afterHash, file.afterText)) return false
    total += Buffer.byteLength(file.afterText)
    if (total > MAX_SKILL_TREE_BYTES) return false
    if (action === 'create') {
      // A new tree has no previous bytes; null is the only absent sentinel.
      if (file.beforeHash !== null || file.beforeText !== null) return false
    } else {
      // An update replaces only SKILL.md and must record the exact prior bytes.
      if (index !== 0 || files.length !== 1 || !validSkillText(file.beforeText, maxBytes)
        || !hashMatches(file.beforeHash, file.beforeText) || file.beforeHash === file.afterHash) return false
    }
  }
  return true
}

export function makeSkillRecord({ action, name, originCwd, docs, before, source = 'review', sessionId }) {
  if (source !== 'tool' && source !== 'review') throw invalidRecord()
  if ((action !== 'create' && action !== 'update') || !Array.isArray(docs)
    || docs.length < 1 || docs.length > (action === 'create' ? MAX_SKILL_SUPPORT_FILES + 1 : 1)) throw invalidRecord()
  if (action === 'update' && (!before || !exactKeys(before, ['text', 'hash'])
    || typeof before.text !== 'string' || !hashMatches(before.hash, before.text))) throw invalidRecord()
  const files = docs.map((doc, index) => {
    if (!exactKeys(doc, ['path', 'content']) || typeof doc.content !== 'string' || !doc.content.isWellFormed()) {
      throw invalidRecord()
    }
    if (index === 0 && doc.path !== 'SKILL.md') throw invalidRecord()
    return {
      path: index === 0 ? 'SKILL.md' : doc.path,
      beforeHash: action === 'update' ? before.hash : null,
      beforeText: action === 'update' ? before.text : null,
      afterHash: hash(doc.content),
      afterText: doc.content,
    }
  })
  const record = identify({
    kind: 'skill', source, sessionId: sessionId ?? '', summary: skillSummary(action, name),
    skill: { action, name, originCwd, files },
  })
  if (!validSkillRecord(record, record.id)) throw invalidRecord()
  return record
}

export function makeMemoryRecord({ target, before, batch, source, sessionId }) {
  if (!before || !batch || batch.ok === false || batch.changed === false
    || (before.target !== undefined && before.target !== target)
    || (batch.target !== undefined && batch.target !== target) || !boundedText(batch.text)) throw invalidRecord()
  const count = [batch.added, batch.patched, batch.removed].reduce((sum, n) =>
    Number.isSafeInteger(n) && n >= 0 && n <= 20 ? sum + n : sum, 0)
  // Never persist the supplied summary: it could include an entry preview.
  const fields = {
    kind: 'memory', source, sessionId: sessionId ?? '', target,
    summary: summaryFor(count <= 20 ? count : 0),
    before: { revision: before.revision, text: before.text },
    after: { revision: hash(batch.text), text: batch.text, entries: Array.isArray(batch.entries) ? [...batch.entries] : null },
  }
  const record = identify(fields)
  if (!validId(record.id) || !validMemoryRecord(record, record.id)) throw invalidRecord()
  return record
}

function identify(fields) {
  const createdAt = new Date().toISOString()
  const id = timestamp(createdAt) + '-' + randomBytes(3).toString('hex')
  return { ...fields, id, createdAt }
}

function decode(raw, id) {
  try {
    const record = strictJSON(raw)
    const approval = record?.approval
    if (approval !== undefined && approval !== 'pending' && approval !== 'started') throw invalidRecord()
    if (approval !== undefined) delete record.approval
    if (validMemoryRecord(record, id) || validSkillRecord(record, id)) return { record, approval }
  } catch { /* malformed JSON */ }
  throw pendingIO()
}

export function pendingSummary(record) {
  const { id, kind, createdAt, source, summary } = record
  // Skill summaries never expose the stored origin directory, only its name.
  return kind === 'skill'
    ? { id, kind, createdAt, source, name: record.skill.name, summary }
    : { id, kind, createdAt, source, target: record.target, summary }
}

function safeIO(operation) {
  try { return operation() } catch { throw pendingIO() }
}

function withQueueLock(path, work) {
  let entry = locks.get(path)
  if (!entry) {
    entry = { run: createLock(), users: 0 }
    locks.set(path, entry)
  }
  entry.users++
  return entry.run(work).finally(() => {
    if (--entry.users === 0) locks.delete(path)
  })
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino
const sameBytesStat = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
const privateRecordFile = (stat) => stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o7777) === 0o600
const identity = (path) => safeIO(() => lstatSync(path))
const checkPrivateDirectory = (path) => safeIO(() => privateDirectory(path))

function optionalStat(path) {
  try { return lstatSync(path) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw pendingIO()
  }
}

export function createPendingStorage(root) {
  root = checkPrivateDirectory(root)
  const rootIdentity = identity(root)
  const directory = join(root, 'pending')
  let directoryIdentity

  function checkRoot() {
    if (!sameFile(rootIdentity, identity(root))) throw pendingIO()
    checkPrivateDirectory(root)
  }

  function checkQueue() {
    checkRoot()
    if (directoryIdentity && !sameFile(directoryIdentity, identity(directory))) throw pendingIO()
    checkPrivateDirectory(directory)
    directoryIdentity ??= identity(directory)
  }

  const filename = (id) => join(directory, checkPendingId(id) + '.json')
  const temporary = (id) => join(directory, '.' + checkPendingId(id) + '.tmp')

  function openQueue() {
    checkQueue()
    const fd = safeIO(() => openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW))
    try {
      if (!sameFile(directoryIdentity, fstatSync(fd))) throw pendingIO()
      return fd
    } catch {
      try { closeSync(fd) } catch { /* best effort */ }
      throw pendingIO()
    }
  }

  function names() {
    checkQueue()
    return safeIO(() => readdirSync(directory)).flatMap((name) => {
      const id = name.slice(0, -5)
      return name.endsWith('.json') && validId(id) ? [id] : []
    })
  }

  function read(id) {
    const path = filename(id)
    checkQueue()
    // A crash between link and unlink can leave exactly two names for the inode.
    // Recover only our private publication pair, never a link to another file.
    const stat = optionalStat(path)
    if (stat?.nlink === 2 && privateRecordFile(stat)) {
      const temp = temporary(id)
      const other = optionalStat(temp)
      if (other?.nlink === 2 && sameFile(stat, other)) safeIO(() => unlinkSync(temp))
    }
    const raw = safeIO(() => readPrivateText(path, MAX_PENDING_BYTES, { absent: true }))
    return raw === null ? null : { ...decode(raw, id), raw }
  }

  async function publish(id, raw, { signal, beforePublish }) {
    const path = filename(id)
    const temp = temporary(id)
    const fd = openQueue()
    let handle
    let visible = false
    let created
    try {
      if (optionalStat(path)) return false
      try { handle = await open(temp, 'wx', 0o600) } catch (error) {
        if (error.code === 'EEXIST') return false
        throw pendingIO()
      }
      try {
        created = await handle.stat()
        await handle.chmod(0o600)
        await handle.writeFile(raw, 'utf8')
        await handle.sync()
        const staged = await handle.stat()
        await handle.close()
        handle = undefined
        checkSignal(signal)
        beforePublish()
        checkSignal(signal)
        checkQueue()
        const file = identity(temp)
        if (!privateRecordFile(file) || file.nlink !== 1 || !sameFile(staged, file) || !sameBytesStat(staged, file)) throw pendingIO()
        // link(2) creates the ID atomically, and fails if ANY node exists there.
        try { linkSync(temp, path) } catch (error) {
          if (error.code === 'EEXIST') return false
          throw pendingIO()
        }
        visible = true
        unlinkSync(temp)
        created = undefined
        fsyncSync(fd)
        return true
      } catch (error) {
        if (visible && read(id)?.raw === raw) return true
        if (error instanceof MemoryError || error?.name === 'AbortError') throw error
        throw pendingIO()
      }
    } finally {
      if (handle) await handle.close().catch(() => {})
      if (created) {
        try {
          checkQueue()
          if (sameFile(created, lstatSync(temp))) unlinkSync(temp)
        } catch { /* best effort without touching a replacement */ }
      }
      try { closeSync(fd) } catch { /* sync already has its own result */ }
    }
  }

  return {
    run: (work) => withQueueLock(directory, work),
    count: () => names().length,
    list: () => names().sort().reverse().slice(0, MAX_PENDING_COUNT).flatMap((id) => {
      try {
        const item = read(id)
        return item ? [pendingSummary(item.record)] : []
      } catch {
        return [{ id, kind: 'corrupt', createdAt: '' }]
      }
    }),
    read,
    quarantine(id) {
      const fd = openQueue()
      try {
        const path = filename(id)
        const stat = identity(path)
        if (!privateRecordFile(stat) || stat.nlink !== 1) throw pendingIO()
        const archived = path + '.corrupt-' + randomBytes(8).toString('hex')
        if (optionalStat(archived)) throw pendingIO()
        safeIO(() => { renameSync(path, archived); fsyncSync(fd) })
      } finally {
        closeSync(fd)
      }
    },
    beginApproval(id, raw, record) {
      const fd = openQueue()
      const path = filename(id)
      const temp = temporary(id)
      const next = JSON.stringify({ ...record, approval: 'started' }) + '\n'
      let handle
      let created = false
      try {
        if (read(id)?.raw !== raw) throw fileChanged()
        handle = openSync(temp, 'wx', 0o600)
        created = true
        writeFileSync(handle, next, 'utf8')
        fsyncSync(handle)
        closeSync(handle)
        handle = undefined
        renameSync(temp, path)
        created = false
        fsyncSync(fd)
        return next
      } finally {
        if (handle !== undefined) closeSync(handle)
        if (created) unlinkSync(temp)
        closeSync(fd)
      }
    },
    async stage(first, options) {
      for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt++) {
        checkSignal(options.signal)
        const record = attempt === 0 ? first : identify(first)
        const raw = JSON.stringify({ ...record, approval: 'pending' }) + '\n'
        if (Buffer.byteLength(raw) > MAX_PENDING_BYTES) throw invalidRecord()
        if (await publish(record.id, raw, options)) return record
      }
      throw pendingIO()
    },
    remove(id, raw) {
      const fd = openQueue()
      try {
        const path = filename(id)
        if (safeIO(() => readPrivateText(path, MAX_PENDING_BYTES, { absent: true })) !== raw) throw fileChanged()
        safeIO(() => { unlinkSync(path); fsyncSync(fd) })
      } finally {
        try { closeSync(fd) } catch { /* sync already has its own result */ }
      }
    },
    currentRevision(target) {
      checkRoot()
      const file = FILES.get(target)
      if (!file) throw invalidRecord()
      return hash(safeIO(() => readPrivateText(join(root, file), MAX_MEMORY_BYTES, { absent: true })) ?? '')
    },
  }
}
