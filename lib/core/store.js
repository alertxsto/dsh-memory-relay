import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readSync, renameSync, unlinkSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { TextDecoder } from 'node:util'
import { canonicalText, parseEntries, TARGETS, usageFor, validateText } from './engine.js'
import { MemoryError } from './errors.js'

export const MAX_MEMORY_BYTES = 128 * 1024
const FILES = { memory: 'MEMORY.md', user: 'USER.md' }
const uid = process.getuid?.()
const { O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants
// Keep the BOM in the decoded text, so validation can reject it and the revision
// still reflects the exact UTF-8 bytes. Fatal decoding rejects non-canonical UTF-8.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

export const EMPTY_REVISION = hash('')

function io(message) {
  return new MemoryError('memory/io', message)
}

function invalidRequest(message) {
  return new MemoryError('memory/invalid-request', message)
}

function disk(operation, message) {
  try {
    return operation()
  } catch (error) {
    if (error instanceof MemoryError) throw error
    throw io(message)
  }
}

function absolutePath(path) {
  if (typeof path !== 'string' || path.includes('\0') || !isAbsolute(path)) {
    throw io('Memory storage requires an absolute path.')
  }
  return resolve(path)
}

export function resolveStorageRoot(options) {
  const { storageDir, profileDir } = options ?? {}
  if (storageDir !== undefined && storageDir !== '') {
    if (typeof storageDir !== 'string') throw io('Invalid memory storage override.')
    const expanded = storageDir === '~' ? homedir()
      : storageDir.startsWith('~/') ? join(absolutePath(homedir()), storageDir.slice(2))
        : storageDir
    return absolutePath(expanded)
  }
  if (profileDir === undefined || profileDir === null || profileDir === '') {
    throw io('No host profile directory or memory storage override is available.')
  }
  return join(absolutePath(profileDir), 'memories')
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino
}

function sameContentsStat(a, b) {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

function directoryStat(path, create = false) {
  if (uid === undefined || O_NOFOLLOW === undefined || O_DIRECTORY === undefined || O_NONBLOCK === undefined) {
    throw io('Private memory storage is unsupported on this platform.')
  }
  return disk(() => {
    let component = parse(path).root
    let stat = lstatSync(component)
    // Walk before creating anything; recursive mkdir may follow a symlink and
    // create directories outside the intended tree before it can be rejected.
    for (const part of path.slice(component.length).split(sep).filter(Boolean)) {
      component = join(component, part)
      try {
        stat = lstatSync(component)
      } catch (error) {
        if (!create || error.code !== 'ENOENT') throw error
        try {
          mkdirSync(component, { mode: 0o700 })
        } catch (mkdirError) {
          if (mkdirError.code !== 'EEXIST') throw mkdirError
        }
        stat = lstatSync(component)
      }
      if (!stat.isDirectory()) throw io('Memory storage path contains a link or non-directory.')
    }
    if (stat.uid !== uid || (stat.mode & 0o7777) !== 0o700) {
      throw io('Memory storage directory must be owned by the current user with mode 0700.')
    }
    return stat
  }, 'Memory storage directory is unavailable.')
}

export function privateDirectory(path) {
  const absolute = absolutePath(path)
  directoryStat(absolute, true)
  return absolute
}

function assertPrivateFile(stat) {
  // Read-only private files are also safe to read; published files use 0600.
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== uid || (stat.mode & 0o7177) !== 0) {
    throw io('Memory storage file must be private, regular, owned by the current user, and not linked.')
  }
}

/** Read exact text; only a missing file in a verified directory yields null with absent:true. */
export function readPrivateText(path, maxBytes, { absent = false } = {}) {
  path = absolutePath(path)
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw invalidRequest('Invalid storage byte limit.')
  directoryStat(dirname(path))
  return disk(() => {
    let fd
    try {
      // NONBLOCK prevents opening a FIFO (or replacement) from waiting for a writer.
      fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    } catch (error) {
      if (absent && error.code === 'ENOENT') return null
      throw error
    }
    try {
      const stat = fstatSync(fd)
      assertPrivateFile(stat)
      if (stat.size > maxBytes) throw io('Memory storage file exceeds the read byte limit.')
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset)
        if (count === 0) throw io('Memory storage file changed while reading.')
        offset += count
      }
      const after = fstatSync(fd)
      assertPrivateFile(after)
      if (!sameContentsStat(after, stat)) {
        throw io('Memory storage file changed while reading.')
      }
      try {
        return utf8.decode(bytes)
      } catch {
        throw new MemoryError('memory/invalid-entry', 'Memory storage file is not valid UTF-8.')
      }
    } finally {
      closeSync(fd)
    }
  }, 'Memory storage file could not be read safely.')
}

/** Create an independent FIFO async lock. Rejections do not poison later work. */
export function createLock() {
  let tail = Promise.resolve()
  return (work) => {
    const result = tail.then(work)
    tail = result.then(() => {}, () => {})
    return result
  }
}

const targetLocks = new Map()
function withTargetLock(path, work) {
  let entry = targetLocks.get(path)
  if (!entry) {
    entry = { run: createLock(), users: 0 }
    targetLocks.set(path, entry)
  }
  entry.users++
  return entry.run(work).finally(() => {
    if (--entry.users === 0) targetLocks.delete(path)
  })
}

function checkAborted(signal) {
  if (signal?.aborted) throw new DOMException('Memory write canceled.', 'AbortError')
}

function runBeforePublish(guard) {
  if (guard === undefined) return
  if (typeof guard !== 'function') throw invalidRequest('The publication guard must be a function.')
  const result = guard()
  if (result && typeof result.then === 'function') {
    Promise.resolve(result).catch(() => {})
    throw invalidRequest('The publication guard must be synchronous.')
  }
}

function checkDestination(path) {
  try {
    assertPrivateFile(lstatSync(path))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

/**
 * Sync temp contents before publishing. The last guard/cancellation check and
 * rename have no asynchronous boundary. Sync the directory after publishing.
 * Callers serialize writes; synchronization with external writers is unsupported.
 */
export async function atomicWrite(path, text, { signal, beforePublish } = {}) {
  path = absolutePath(path)
  if (typeof text !== 'string' || !text.isWellFormed()) throw invalidRequest('Expected UTF-8 storage text.')
  checkAborted(signal)
  const parent = dirname(path)
  const directory = directoryStat(parent)
  const temp = join(parent, `.dsh-memory-${randomBytes(12).toString('hex')}.tmp`)
  const directoryFd = disk(() => openSync(parent, O_RDONLY | O_DIRECTORY | O_NOFOLLOW),
    'Memory storage directory could not be opened.')
  let handle
  let staged
  let tempExists = false
  try {
    disk(() => {
      if (!sameFile(directory, fstatSync(directoryFd))) throw io('Memory storage directory changed.')
      checkDestination(path)
    }, 'Memory storage destination could not be checked.')
    try {
      handle = await open(temp, 'wx', 0o600)
      tempExists = true
      await handle.chmod(0o600)
      await handle.writeFile(text, 'utf8')
      await handle.sync()
      staged = await handle.stat()
      await handle.close()
      handle = undefined
    } catch {
      throw io('Memory storage temporary file could not be written and synced.')
    }
    checkAborted(signal)
    runBeforePublish(beforePublish)
    checkAborted(signal)
    disk(() => {
      if (!sameFile(directory, directoryStat(parent))) throw io('Memory storage directory changed.')
      checkDestination(path)
      const candidate = lstatSync(temp)
      assertPrivateFile(candidate)
      if (!sameFile(staged, candidate) || !sameContentsStat(staged, candidate)) {
        throw io('Memory storage temporary file changed.')
      }
      renameSync(temp, path)
    }, 'Memory storage file could not be published.')
    tempExists = false
    try {
      fsyncSync(directoryFd)
    } catch {
      // Rename already happened. A caller must reconcile rather than replay.
      throw new MemoryError('memory/io', 'Memory storage was published but durability could not be confirmed.', { published: true })
    }
  } finally {
    if (handle) await handle.close().catch(() => {})
    if (tempExists) {
      try {
        if (sameFile(directory, directoryStat(parent)) && (!staged || sameFile(staged, lstatSync(temp)))) {
          unlinkSync(temp)
        }
      } catch { /* Best effort, without following a replaced directory. */ }
    }
    try { closeSync(directoryFd) } catch { /* Directory sync has its own result. */ }
  }
}

function modelValidationError(error) {
  switch (error?.code) {
    case 'memory/blocked': return new MemoryError(error.code, 'Stored memory was blocked by validation.')
    case 'memory/overflow': return new MemoryError(error.code, 'Stored memory exceeds its character limit.')
    case 'memory/invalid-entry': return new MemoryError(error.code, 'Stored memory contains an invalid entry.')
    default: return io('Stored memory could not be validated.')
  }
}

/** Storage only: caller selects live policy and authorizes model/owner access. */
export class FileStore {
  #root
  #identity
  #policy

  constructor(root, policy) {
    if (typeof policy !== 'function') throw invalidRequest('A memory storage policy is required.')
    this.#root = absolutePath(root)
    this.#identity = directoryStat(this.#root, true)
    this.#policy = policy
  }

  get root() { return this.#root }

  #config(target, allowDisabled = false) {
    if (!TARGETS.includes(target)) throw invalidRequest('Unknown memory target.')
    const { enabled, limit, scan } = this.#policy(target) ?? {}
    if (enabled === false && !allowDisabled) throw new MemoryError('memory/disabled', 'Memory target is disabled.')
    if (typeof enabled !== 'boolean' || !Number.isSafeInteger(limit) || limit < 1) {
      throw io('Memory storage policy is unavailable.')
    }
    return { enabled, limit, scan: scan !== false }
  }

  #path(target) {
    return join(this.#root, FILES[target])
  }

  #raw(target) {
    if (!sameFile(this.#identity, directoryStat(this.#root))) throw io('Memory storage directory changed.')
    const text = readPrivateText(this.#path(target), MAX_MEMORY_BYTES, { absent: true }) ?? ''
    return { text, revision: hash(text) }
  }

  read(target) {
    const { limit, scan } = this.#config(target)
    const raw = this.#raw(target)
    try {
      const { entries, usage } = validateText(raw.text, limit, { scan })
      return { target, limit, entries, ...raw, usage }
    } catch (error) {
      // No validator details or raw disk text can escape through the model read.
      throw modelValidationError(error)
    }
  }

  readOwner(target) {
    const { enabled, limit, scan } = this.#config(target, true)
    if (!enabled) return { target, enabled, text: '', revision: EMPTY_REVISION, usage: usageFor('', limit) }
    let raw
    try {
      raw = this.#raw(target)
    } catch (error) {
      return { target, enabled, text: null, revision: null, usage: null,
        error: { code: error.code, message: error.message } }
    }
    try {
      const { usage } = validateText(raw.text, limit, { scan })
      return { target, enabled, ...raw, usage }
    } catch (error) {
      // Give repair UI a useful counter even when policy blocks this content.
      let counted = raw.text
      try { counted = canonicalText(parseEntries(raw.text, { scan: false })) } catch { /* Count raw if malformed. */ }
      const safe = modelValidationError(error)
      return { target, enabled, ...raw, usage: usageFor(counted, limit),
        error: { code: safe.code, message: safe.message } }
    }
  }

  async commit(target, text, expectedRevision, { signal, beforePublish } = {}) {
    if (!TARGETS.includes(target)) throw invalidRequest('Unknown memory target.')
    const path = this.#path(target)
    return withTargetLock(path, async () => {
      checkAborted(signal)
      const checkRevision = () => {
        if (typeof expectedRevision !== 'string' || !/^[0-9a-f]{64}$/.test(expectedRevision)) {
          throw invalidRequest('Expected a concrete memory revision.')
        }
        if (this.#raw(target).revision !== expectedRevision) {
          throw new MemoryError('memory/conflict', 'Memory revision changed. Reload before saving.')
        }
      }
      const validate = ({ limit, scan }) => {
        if (typeof text === 'string' && Buffer.byteLength(text) > MAX_MEMORY_BYTES) {
          throw invalidRequest('Memory text exceeds the storage byte limit.')
        }
        const { entries, text: canonical, usage } = validateText(text, limit, { scan })
        if (Buffer.byteLength(canonical) > MAX_MEMORY_BYTES) {
          throw invalidRequest('Canonical memory text exceeds the storage byte limit.')
        }
        return { target, limit, entries, text: canonical, revision: hash(canonical), usage }
      }
      const policy = this.#config(target)
      checkRevision()
      const staged = validate(policy)
      let result
      await atomicWrite(path, staged.text, { signal, beforePublish: () => {
        runBeforePublish(beforePublish)
        checkAborted(signal)
        const current = this.#config(target)
        checkRevision()
        result = validate(current)
        // Never publish staged bytes if validation no longer describes them.
        if (result.text !== staged.text) throw io('Validated memory text changed before publication.')
      } })
      return result
    })
  }
}
