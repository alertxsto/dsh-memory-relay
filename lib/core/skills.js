import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import {
  chmodSync, closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, parse as parsePath, resolve, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { MemoryError } from './errors.js'
import { validateDocument } from './security.js'
import { createLock, hash, readPrivateText } from './store.js'

export const MAX_SKILL_BYTES = 16 * 1024
export const MAX_SUPPORT_BYTES = 32 * 1024
export const MAX_SKILL_TREE_BYTES = 128 * 1024
export const MAX_SUPPORT_DOCUMENTS = 3
export const MAX_DESCRIPTION_CHARACTERS = 1024
export const MIN_SKILL_BODY_CHARACTERS = 20
export const SKILL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

const uid = process.getuid?.()
const { O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW, O_RDONLY, O_WRONLY } = constants
const SUPPORTED = uid !== undefined && O_CREAT !== undefined && O_DIRECTORY !== undefined
  && O_EXCL !== undefined && O_NOFOLLOW !== undefined && O_RDONLY !== undefined && O_WRONLY !== undefined

const TEMP_NAME = /^\.dsh-memory-[a-f0-9]{24}\.tmp$/
const SUPPORT_ROOTS = new Set(['references', 'examples'])
const SCRIPT_NAME = /\.(?:cjs|mjs|js|jsx|ts|tsx|sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|php|go|rs|exe|dll|so|dylib|bin|com)$/i

function unavailable(message = 'Skill storage is unavailable in this environment.') {
  return new MemoryError('memory/unavailable', message)
}

function io(message = 'Skill storage could not be accessed safely.') {
  return new MemoryError('memory/io', message)
}

function invalid(message, reason) {
  return new MemoryError('skill/invalid', message, reason === undefined ? {} : { reason })
}

function conflict(message, reason) {
  return new MemoryError('skill/conflict', message, reason === undefined ? {} : { reason })
}

function aborted() {
  return new DOMException('Skill write canceled.', 'AbortError')
}

function checkPlatform() {
  if (!SUPPORTED) throw unavailable()
}

function disk(operation, message) {
  try {
    return operation()
  } catch (error) {
    if (error instanceof MemoryError || error?.name === 'AbortError') throw error
    throw io(message)
  }
}

function absolutePath(value, message) {
  if (typeof value !== 'string' || value === '' || value.includes('\0') || !isAbsolute(value)) throw io(message)
  return resolve(value)
}

function expandedPath(value, message) {
  if (typeof value === 'string' && value === '~') return absolutePath(homedir(), message)
  if (typeof value === 'string' && value.startsWith('~/')) {
    return absolutePath(join(homedir(), value.slice(2)), message)
  }
  return absolutePath(value, message)
}

const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino
const sameSize = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
const codePoints = (value) => [...value].length
const stripCarriageReturn = (value) => value.endsWith('\r') ? value.slice(0, -1) : value

function isMapping(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertPrivateDirectory(stat) {
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o7777) !== 0o700) {
    throw io('Skill storage directory must be a private 0700 directory owned by the current user.')
  }
}

function assertPrivateFile(stat) {
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== uid || (stat.mode & 0o7177) !== 0) {
    throw io('Skill storage file must be a regular private file owned by the current user and not linked.')
  }
}

/**
 * Walk every component below the filesystem root. Existing links and non-directories
 * are refused before anything is created; with create=true, absent components are
 * made 0700 one at a time. The final directory must be private.
 */
function verifyDirectoryChain(path, { create = false } = {}) {
  if (!SUPPORTED) throw unavailable()
  const parsed = parsePath(path)
  let component = parsed.root
  let stat = disk(() => lstatSync(component), 'Skill storage path is unavailable.')
  if (!stat.isDirectory()) throw io('Skill storage path contains a link or non-directory.')
  const parts = path.slice(component.length).split(sep).filter(Boolean)
  if (parts.length === 0) throw io('The filesystem root cannot be used as a skill root.')
  let current = stat
  for (let index = 0; index < parts.length; index++) {
    component = join(component, parts[index])
    try {
      current = lstatSync(component)
    } catch (error) {
      if (error.code !== 'ENOENT') throw io('Skill storage path is unavailable.')
      if (!create) throw io('Skill storage path does not exist.')
      try {
        mkdirSync(component, { mode: 0o700 })
      } catch (mkdirError) {
        if (mkdirError.code !== 'EEXIST') throw io('Skill storage directory could not be created.')
      }
      try {
        chmodSync(component, 0o700)
      } catch {
        throw io('Skill storage directory could not be made private.')
      }
      try {
        current = lstatSync(component)
      } catch {
        throw io('Skill storage directory is unavailable.')
      }
    }
    if (!current.isDirectory()) throw io('Skill storage path contains a link or non-directory.')
    if (index === parts.length - 1) assertPrivateDirectory(current)
  }
  return current
}

function verifyRoot(root, identity) {
  const current = verifyDirectoryChain(root)
  if (!sameIdentity(current, identity)) throw io('Skill storage root changed.')
  return current
}

function verifyPrivateBundle(path, identity) {
  const stat = disk(() => lstatSync(path), 'Skill bundle is unavailable.')
  if (!stat.isDirectory()) throw io('Skill bundle must be a real directory.')
  assertPrivateDirectory(stat)
  if (!sameIdentity(stat, identity)) throw io('Skill bundle changed.')
  return stat
}

export function resolveSkillsRoot(options = {}) {
  checkPlatform()
  const { dshHome, configuredRoot } = options ?? {}
  const hasHome = dshHome !== undefined && dshHome !== null && dshHome !== ''
  const hasConfigured = configuredRoot !== undefined && configuredRoot !== null && configuredRoot !== ''
  if (!hasHome && !hasConfigured) {
    throw new MemoryError('memory/unavailable', 'The DSH home directory or a verified skill root is required.')
  }
  const home = hasHome ? expandedPath(dshHome, 'The DSH home directory must be an absolute path.') : undefined
  const configured = hasConfigured
    ? expandedPath(configuredRoot, 'The configured skill root must be an absolute path.')
    : undefined
  let root
  if (home !== undefined) {
    const expected = join(home, 'skills')
    // A different provider root cannot be verified here, so proposals must stay
    // disabled rather than writing into a guessed catalog directory.
    if (configured !== undefined && configured !== expected) {
      throw new MemoryError('memory/unavailable', 'The configured skill root cannot be verified against the DSH home.')
    }
    root = expected
  } else {
    root = configured
  }
  verifyDirectoryChain(root, { create: true })
  return root
}

function requiredString(data, key, label, reason) {
  if (!Object.hasOwn(data, key) || typeof data[key] !== 'string' || data[key].length === 0) {
    throw invalid('Skill frontmatter requires a non-empty ' + label + '.', reason)
  }
  return data[key]
}

function readLocked(data) {
  if (!Object.hasOwn(data, 'metadata')) return false
  const metadata = data.metadata
  if (!isMapping(metadata)) throw invalid('Skill metadata must be a YAML mapping.', 'metadata')
  if (!Object.hasOwn(metadata, 'dsh')) return false
  const dsh = metadata.dsh
  if (!isMapping(dsh)) throw invalid('Skill metadata.dsh must be a YAML mapping.', 'metadata')
  if (!Object.hasOwn(dsh, 'locked')) return false
  if (typeof dsh.locked !== 'boolean') throw invalid('Skill lock marker must be a boolean.', 'locked')
  return dsh.locked
}

export function parseSkillDocument(text) {
  checkPlatform()
  if (typeof text !== 'string') throw invalid('Skill document must be text.', 'type')
  if (Buffer.byteLength(text, 'utf8') > MAX_SKILL_BYTES) {
    throw invalid('SKILL.md exceeds the 16 KiB limit.', 'too-large')
  }
  // Structural checks and the security scanner apply to the exact bytes that
  // will be published. validateDocument returns the text unchanged.
  validateDocument(text)
  const firstNewline = text.indexOf('\n')
  if (firstNewline < 0 || stripCarriageReturn(text.slice(0, firstNewline)) !== '---') {
    throw invalid('SKILL.md must begin with a single YAML frontmatter block.', 'frontmatter')
  }
  let lineStart = firstNewline + 1
  let closingStart = -1
  let bodyStart = -1
  while (lineStart <= text.length) {
    const newline = text.indexOf('\n', lineStart)
    const lineEnd = newline < 0 ? text.length : newline
    if (stripCarriageReturn(text.slice(lineStart, lineEnd)) === '---') {
      closingStart = lineStart
      bodyStart = newline < 0 ? text.length : newline + 1
      break
    }
    if (newline < 0) break
    lineStart = newline + 1
  }
  if (closingStart < 0) throw invalid('SKILL.md frontmatter is not closed by a --- line.', 'frontmatter')
  const yamlText = text.slice(firstNewline + 1, closingStart)
  if (yamlText.trim().length === 0) throw invalid('SKILL.md frontmatter must be a YAML mapping.', 'frontmatter')
  let data
  try {
    data = parseYaml(yamlText, {
      maxAliasCount: 0, // Reject aliases entirely; bounds anchor expansion.
      uniqueKeys: true,
      version: '1.2',
      schema: 'core',
    })
  } catch {
    throw invalid('SKILL.md frontmatter is not valid, uniquely-keyed YAML.', 'frontmatter')
  }
  if (!isMapping(data)) throw invalid('SKILL.md frontmatter must be a YAML mapping.', 'frontmatter')
  const name = requiredString(data, 'name', 'name', 'name')
  const description = requiredString(data, 'description', 'description', 'description')
  if (description.trim().length === 0) throw invalid('Skill description must not be blank.', 'description')
  if (codePoints(description) > MAX_DESCRIPTION_CHARACTERS) {
    throw invalid('Skill description exceeds 1,024 characters.', 'description-too-large')
  }
  const body = text.slice(bodyStart).trim()
  if (codePoints(body) < MIN_SKILL_BODY_CHARACTERS) {
    throw invalid('Skill body must be at least 20 characters.', 'body-too-short')
  }
  return { name, description, body, locked: readLocked(data), raw: text }
}

function validateSkillName(name) {
  if (typeof name !== 'string' || name.length < 2 || name.length > 64 || !SKILL_NAME_PATTERN.test(name)) {
    throw invalid('Skill name is invalid.', 'name')
  }
  return name
}

function validateRelativeTreePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024) {
    throw invalid('Skill document path is invalid.', 'path')
  }
  if (path.includes('\\') || path.includes('?') || path.includes('#')) {
    throw invalid('Skill document path must be a relative POSIX path without URL syntax.', 'path')
  }
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) {
    throw invalid('Skill document path must be relative.', 'path')
  }
  if (/[\u0000-\u001F\u007F-\u009F]/.test(path)) {
    throw invalid('Skill document path contains a prohibited character.', 'path')
  }
  const segments = path.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw invalid('Skill document path contains an empty or dot segment.', 'path')
    }
  }
  if (SCRIPT_NAME.test(path)) throw invalid('Skill trees cannot contain scripts.', 'script')
  return segments
}

function validateSupportPath(path, segments) {
  if (segments.length < 2 || segments.length > 3) {
    throw invalid('Skill support documents must have two or three path segments.', 'path')
  }
  if (!SUPPORT_ROOTS.has(segments[0])) {
    throw invalid('Skill support documents must live under references/ or examples/.', 'path')
  }
  const base = segments[segments.length - 1]
  if (base === 'SKILL.md') throw invalid('A skill tree contains exactly one SKILL.md at its root.', 'path')
  if (!base.endsWith('.md') || base.length <= 3) {
    throw invalid('Skill support documents must be Markdown .md files.', 'path')
  }
}

export function validateSkillTree(options = {}) {
  checkPlatform()
  const { name, docs } = options ?? {}
  validateSkillName(name)
  if (!Array.isArray(docs)) throw invalid('Skill documents must be an array.', 'docs')
  const seen = new Set()
  const entries = []
  let skillEntry = null
  let supportCount = 0
  let total = 0
  for (const doc of docs) {
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      throw invalid('Each skill document must be a path/content object.', 'docs')
    }
    const { path, content } = doc
    if (typeof path !== 'string' || typeof content !== 'string') {
      throw invalid('Each skill document requires string path and content.', 'docs')
    }
    const segments = validateRelativeTreePath(path)
    if (seen.has(path)) throw invalid('Skill document paths must be unique.', 'duplicate-path')
    seen.add(path)
    if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_TREE_BYTES) {
      throw invalid('Skill document exceeds the 128 KiB tree limit.', 'too-large')
    }
    if (path === 'SKILL.md') {
      if (skillEntry !== null) throw invalid('A skill tree must contain exactly one SKILL.md.', 'skill-document')
      if (Buffer.byteLength(content, 'utf8') > MAX_SKILL_BYTES) {
        throw invalid('SKILL.md exceeds the 16 KiB limit.', 'too-large')
      }
      skillEntry = { path, content, bytes: Buffer.byteLength(content, 'utf8') }
    } else {
      validateSupportPath(path, segments)
      const bytes = Buffer.byteLength(content, 'utf8')
      if (bytes > MAX_SUPPORT_BYTES) {
        throw invalid('A skill support document exceeds the 32 KiB limit.', 'too-large')
      }
      supportCount++
      if (supportCount > MAX_SUPPORT_DOCUMENTS) {
        throw invalid('A skill tree may contain at most three support documents.', 'too-many-documents')
      }
      entries.push({ path, content, bytes })
    }
  }
  if (skillEntry === null) throw invalid('A skill tree must contain exactly one SKILL.md.', 'skill-document')
  entries.unshift(skillEntry)
  total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
  if (total > MAX_SKILL_TREE_BYTES) throw invalid('Skill tree exceeds the 128 KiB limit.', 'too-large')
  for (const entry of entries) validateDocument(entry.content)
  const skill = parseSkillDocument(skillEntry.content)
  if (skill.name !== name) {
    throw invalid('Skill frontmatter name must match the skill directory name.', 'name-mismatch')
  }
  if (skill.locked) throw conflict('Locked skills cannot be created or modified.', 'locked')
  return { name, skill, docs: entries.map(({ path, content, bytes }) => ({ path, content, bytes })), bytes: total }
}

export function updateSkillDocument(options = {}) {
  checkPlatform()
  const { currentText, nextText, dirName } = options ?? {}
  validateSkillName(dirName)
  const current = parseSkillDocument(currentText)
  if (current.name !== dirName) throw invalid('Current SKILL.md name does not match the skill directory.', 'name-mismatch')
  if (current.locked) throw conflict('Locked skills cannot be updated.', 'locked')
  const next = parseSkillDocument(nextText)
  if (next.name !== dirName) throw invalid('Proposed SKILL.md name must match the skill directory.', 'name-mismatch')
  if (next.locked) throw conflict('A locked skill cannot be proposed.', 'locked')
  return { name: dirName, current, next, text: nextText, hash: hash(nextText) }
}

const skillLocks = new Map()

function withSkillLock(path, work) {
  let entry = skillLocks.get(path)
  if (!entry) {
    entry = { run: createLock(), users: 0 }
    skillLocks.set(path, entry)
  }
  entry.users++
  return entry.run(work).finally(() => {
    if (--entry.users === 0) skillLocks.delete(path)
  })
}

function checkAbort(signal) {
  if (signal?.aborted) throw aborted()
}

function callBeforePublish(guard) {
  if (guard === undefined) return
  if (typeof guard !== 'function') throw invalid('The skill publication guard must be a function.', 'guard')
  // The guard is caller-supplied policy (approval queue fences); its error is
  // returned unchanged so the caller keeps the pending-safe failure category.
  const result = guard()
  if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
    Promise.resolve(result).catch(() => {})
    throw invalid('The skill publication guard must be synchronous.', 'guard')
  }
}

function assertAbsent(path) {
  let stat
  try {
    stat = lstatSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw io('Skill destination could not be checked.')
  }
  if (stat !== undefined) throw conflict('A skill with this name already exists.', 'destination-exists')
}

function prepareExistingRoot(root) {
  checkPlatform()
  const rootPath = expandedPath(root, 'Skill storage requires an absolute root path.')
  verifyDirectoryChain(rootPath)
  return rootPath
}

function makeToken() {
  return randomBytes(12).toString('hex')
}

function ensureStageDirectory(staging, segments) {
  let current = staging
  for (const segment of segments) {
    current = join(current, segment)
    let stat
    try {
      stat = lstatSync(current)
    } catch (error) {
      if (error.code !== 'ENOENT') throw io('Skill staging directory could not be created.')
      try {
        mkdirSync(current, { mode: 0o700 })
      } catch (mkdirError) {
        if (mkdirError.code !== 'EEXIST') throw io('Skill staging directory could not be created.')
      }
      try {
        chmodSync(current, 0o700)
      } catch {
        throw io('Skill staging directory could not be made private.')
      }
      try {
        stat = lstatSync(current)
      } catch {
        throw io('Skill staging directory is unavailable.')
      }
    }
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o7777) !== 0o700) {
      throw io('Skill staging directory is not private.')
    }
  }
  return current
}

function writeStagedFile(path, text) {
  const flags = O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW
  let fd
  try {
    fd = openSync(path, flags, 0o600)
  } catch {
    throw io('Skill staging file could not be created.')
  }
  let staged
  try {
    writeFileSync(fd, text, 'utf8')
    fchmodSync(fd, 0o600)
    fsyncSync(fd)
    staged = fstatSync(fd)
  } catch {
    throw io('Skill staging file could not be written and synced.')
  } finally {
    try { closeSync(fd) } catch { /* best effort */ }
  }
  const stat = disk(() => lstatSync(path), 'Skill staging file is unavailable.')
  assertPrivateFile(stat)
  if (!sameIdentity(stat, staged) || !sameSize(stat, staged)
    || stat.size !== Buffer.byteLength(text, 'utf8')) {
    throw io('Skill staging file changed.')
  }
  return stat
}

function syncDirectory(path) {
  const fd = openSync(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    try { closeSync(fd) } catch { /* best effort */ }
  }
}

function syncStagedDirectories(staging, docs) {
  const directories = new Set([staging])
  for (const doc of docs) {
    const segments = doc.path.split('/')
    let current = staging
    for (const segment of segments.slice(0, -1)) {
      current = join(current, segment)
      directories.add(current)
    }
  }
  const ordered = [...directories].sort((a, b) => b.length - a.length)
  try {
    for (const directory of ordered) syncDirectory(directory)
  } catch {
    throw io('Skill staging directory could not be synced.')
  }
}

function assertStagedTree(staging, docs) {
  const expectedFiles = new Map(docs.map((doc) => [doc.path, doc.content]))
  const expectedDirectories = new Set()
  for (const doc of docs) {
    const segments = doc.path.split('/')
    for (let index = 1; index < segments.length; index++) {
      expectedDirectories.add(segments.slice(0, index).join('/'))
    }
  }
  const found = new Set()
  function walk(segments) {
    const directory = join(staging, ...segments)
    const entries = disk(() => readdirSync(directory).sort(), 'Skill staging tree could not be read.')
    for (const name of entries) {
      const nextSegments = [...segments, name]
      const relative = nextSegments.join('/')
      const path = join(directory, name)
      let stat
      try {
        stat = lstatSync(path)
      } catch {
        throw io('Skill staging entry is unavailable.')
      }
      if (stat.isDirectory()) {
        if (!expectedDirectories.has(relative)) throw io('Skill staging tree contains an unexpected directory.')
        assertPrivateDirectory(stat)
        walk(nextSegments)
        continue
      }
      if (!stat.isFile()) throw io('Skill staging entries must be regular files.')
      assertPrivateFile(stat)
      if (!expectedFiles.has(relative)) throw io('Skill staging tree contains an unexpected file.')
      const limit = relative === 'SKILL.md' ? MAX_SKILL_BYTES : MAX_SUPPORT_BYTES
      const content = disk(() => readPrivateText(path, limit), 'Skill staging file could not be read safely.')
      if (content !== expectedFiles.get(relative)) throw io('Skill staging file changed.')
      found.add(relative)
    }
  }
  walk([])
  if (found.size !== expectedFiles.size) throw io('Skill staging tree is incomplete.')
}

function cleanupDirectory(path, identity, root, rootIdentity) {
  try {
    if (rootIdentity !== undefined) {
      let currentRoot
      try {
        currentRoot = verifyDirectoryChain(root)
      } catch {
        return
      }
      if (!sameIdentity(currentRoot, rootIdentity)) return
    }
    if (identity !== undefined) {
      let current
      try {
        current = lstatSync(path)
      } catch {
        return
      }
      if (!current.isDirectory() || !sameIdentity(current, identity)) return
    }
    rmSync(path, { recursive: true, force: true })
  } catch { /* Best effort, without following a replaced root. */ }
}

function cleanupFile(path, identity, root, rootIdentity, bundle, bundleIdentity) {
  try {
    if (rootIdentity !== undefined) {
      let currentRoot
      try {
        currentRoot = verifyDirectoryChain(root)
      } catch {
        return
      }
      if (!sameIdentity(currentRoot, rootIdentity)) return
    }
    if (bundleIdentity !== undefined) {
      let currentBundle
      try {
        currentBundle = lstatSync(bundle)
      } catch {
        return
      }
      if (!currentBundle.isDirectory() || !sameIdentity(currentBundle, bundleIdentity)) return
    }
    if (identity !== undefined) {
      let current
      try {
        current = lstatSync(path)
      } catch {
        return
      }
      if (!current.isFile() || !sameIdentity(current, identity)) return
    }
    unlinkSync(path)
  } catch { /* Best effort, without following a replaced directory. */ }
}

export async function createSkill(args = {}, settings = {}) {
  checkPlatform()
  const { root, name, docs } = args ?? {}
  const { signal, beforePublish } = settings ?? {}
  const validated = validateSkillTree({ name, docs })
  const rootPath = prepareExistingRoot(root)
  const destination = join(rootPath, name)
  return withSkillLock(destination, async () => {
    checkAbort(signal)
    const rootIdentity = verifyDirectoryChain(rootPath)
    assertAbsent(destination)
    const staging = join(rootPath, '.dsh-memory-skill-' + makeToken() + '.tmp')
    let stageIdentity
    let stageCreated = false
    let published = false
    try {
      for (let attempt = 0; attempt < 8 && !stageCreated; attempt++) {
        try {
          mkdirSync(staging, { mode: 0o700 })
          stageCreated = true
        } catch (error) {
          if (error.code !== 'EEXIST') throw io('Skill staging directory could not be created.')
          if (attempt === 7) throw io('Skill staging directory could not be created.')
        }
      }
      try {
        chmodSync(staging, 0o700)
      } catch {
        throw io('Skill staging directory could not be made private.')
      }
      stageIdentity = disk(() => lstatSync(staging), 'Skill staging directory is unavailable.')
      assertPrivateDirectory(stageIdentity)
      for (const doc of validated.docs) {
        const segments = doc.path.split('/')
        ensureStageDirectory(staging, segments.slice(0, -1))
      }
      for (const doc of validated.docs) {
        writeStagedFile(join(staging, ...doc.path.split('/')), doc.content)
      }
      syncStagedDirectories(staging, validated.docs)
      checkAbort(signal)
      callBeforePublish(beforePublish)
      checkAbort(signal)
      verifyRoot(rootPath, rootIdentity)
      const currentStage = disk(() => lstatSync(staging), 'Skill staging directory is unavailable.')
      assertPrivateDirectory(currentStage)
      if (!sameIdentity(currentStage, stageIdentity)) throw io('Skill staging directory changed.')
      assertStagedTree(staging, validated.docs)
      assertAbsent(destination)
      disk(() => renameSync(staging, destination), 'Skill tree could not be published.')
      published = true
      try {
        syncDirectory(rootPath)
      } catch {
        throw new MemoryError('memory/io', 'The skill was published but durability could not be confirmed.', { published: true })
      }
    } finally {
      if (!published && stageCreated) cleanupDirectory(staging, stageIdentity, rootPath, rootIdentity)
    }
    const files = validated.docs.map((doc) => ({ path: doc.path, hash: hash(doc.content), bytes: doc.bytes }))
    return {
      name,
      root: rootPath,
      path: destination,
      hash: hash(validated.skill.raw),
      bytes: validated.bytes,
      docs: files,
      files,
    }
  })
}

function assertBundleLayout(bundle, { allowTemps = true } = {}) {
  const names = disk(() => readdirSync(bundle).sort(), 'Skill bundle could not be read.')
  for (const name of names) {
    if (name === 'SKILL.md') continue
    if (allowTemps && TEMP_NAME.test(name)) continue
    const path = join(bundle, name)
    if (!SUPPORT_ROOTS.has(name)) throw invalid('Skill bundle contains an unsupported entry.', 'support')
    const stat = disk(() => lstatSync(path), 'Skill support directory is unavailable.')
    assertPrivateDirectory(stat)
  }
}

function readSupportTree(bundle) {
  const docs = []
  function walk(segments) {
    const directory = join(bundle, ...segments)
    const entries = disk(() => readdirSync(directory).sort(), 'Skill support directory could not be read.')
    for (const name of entries) {
      const nextSegments = [...segments, name]
      const path = join(directory, name)
      const stat = disk(() => lstatSync(path), 'Skill support entry is unavailable.')
      if (stat.isDirectory()) {
        if (nextSegments.length >= 3) throw invalid('Skill support directories are nested too deeply.', 'support')
        assertPrivateDirectory(stat)
        walk(nextSegments)
        continue
      }
      if (!stat.isFile()) throw io('Skill support entries must be regular files.')
      assertPrivateFile(stat)
      if (nextSegments.length < 2 || nextSegments.length > 3) {
        throw invalid('Skill support documents must have two or three path segments.', 'support')
      }
      if (!name.endsWith('.md') || name.length <= 3 || name.startsWith('.')) {
        throw invalid('Skill support documents must be Markdown .md files.', 'support')
      }
      if (name === 'SKILL.md') throw invalid('A skill tree contains exactly one SKILL.md at its root.', 'support')
      if (stat.size > MAX_SUPPORT_BYTES) {
        throw invalid('A skill support document exceeds the 32 KiB limit.', 'too-large')
      }
      const content = disk(
        () => readPrivateText(path, MAX_SUPPORT_BYTES),
        'Skill support document could not be read safely.',
      )
      docs.push({ path: nextSegments.join('/'), content })
    }
  }
  for (const name of SUPPORT_ROOTS) {
    let stat
    try {
      stat = lstatSync(join(bundle, name))
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw io('Skill support directory is unavailable.')
    }
    if (!stat.isDirectory()) throw io('Skill support root must be a real directory.')
    assertPrivateDirectory(stat)
    walk([name])
  }
  docs.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return docs
}

const sameDocs = (a, b) => a.length === b.length
  && a.every((doc, index) => doc.path === b[index].path && doc.content === b[index].content)

export async function updateSkill(args = {}, settings = {}) {
  checkPlatform()
  const hasSupportFields = (value) => value !== null && typeof value === 'object'
    && ('files' in value || 'docs' in value || 'support' in value || 'tree' in value)
  if (hasSupportFields(args) || hasSupportFields(settings)) {
    throw invalid('A skill update may replace only SKILL.md.', 'support-change')
  }
  const { root, name, beforeHash, text } = args ?? {}
  const { signal, beforePublish } = settings ?? {}
  validateSkillName(name)
  if (typeof beforeHash !== 'string' || !/^[a-f0-9]{64}$/.test(beforeHash)) {
    throw invalid('A concrete SKILL.md hash is required.', 'hash')
  }
  if (typeof text !== 'string') throw invalid('A proposed SKILL.md is required.', 'text')
  const rootPath = prepareExistingRoot(root)
  const bundle = join(rootPath, name)
  return withSkillLock(bundle, async () => {
    checkAbort(signal)
    const rootIdentity = verifyDirectoryChain(rootPath)
    let bundleStat
    try {
      bundleStat = lstatSync(bundle)
    } catch (error) {
      if (error.code === 'ENOENT') throw conflict('The skill bundle no longer exists.', 'missing')
      throw io('Skill bundle is unavailable.')
    }
    if (!bundleStat.isDirectory()) throw conflict('The skill bundle is no longer a directory.', 'not-directory')
    assertPrivateDirectory(bundleStat)
    const bundleIdentity = bundleStat
    const skillPath = join(bundle, 'SKILL.md')
    let skillStat
    try {
      skillStat = lstatSync(skillPath)
    } catch (error) {
      if (error.code === 'ENOENT') throw conflict('The skill has no SKILL.md.', 'missing')
      throw io('SKILL.md is unavailable.')
    }
    if (!skillStat.isFile()) throw conflict('SKILL.md is no longer a regular file.', 'not-file')
    assertPrivateFile(skillStat)
    const currentText = disk(() => readPrivateText(skillPath, MAX_SKILL_BYTES), 'SKILL.md could not be read safely.')
    if (hash(currentText) !== beforeHash) throw conflict('SKILL.md changed since it was read.', 'hash-mismatch')
    updateSkillDocument({ currentText, nextText: text, dirName: name })
    assertBundleLayout(bundle)
    const support = readSupportTree(bundle)
    validateSkillTree({ name, docs: [{ path: 'SKILL.md', content: currentText }, ...support] })
    const proposed = validateSkillTree({ name, docs: [{ path: 'SKILL.md', content: text }, ...support] })
    const temporary = join(bundle, '.dsh-memory-' + makeToken() + '.tmp')
    let temporaryStat
    let published = false
    try {
      temporaryStat = writeStagedFile(temporary, text)
      checkAbort(signal)
      callBeforePublish(beforePublish)
      checkAbort(signal)
      verifyRoot(rootPath, rootIdentity)
      verifyPrivateBundle(bundle, bundleIdentity)
      assertBundleLayout(bundle)
      const currentSkill = disk(() => lstatSync(skillPath), 'SKILL.md is unavailable.')
      assertPrivateFile(currentSkill)
      if (!sameIdentity(currentSkill, skillStat)) throw io('SKILL.md changed.')
      const reread = disk(() => readPrivateText(skillPath, MAX_SKILL_BYTES), 'SKILL.md could not be read safely.')
      if (hash(reread) !== beforeHash) throw conflict('SKILL.md changed since it was read.', 'hash-mismatch')
      let currentSupport
      try {
        currentSupport = readSupportTree(bundle)
      } catch {
        throw conflict('Skill support files changed.', 'support-changed')
      }
      if (!sameDocs(currentSupport, support)) throw conflict('Skill support files changed.', 'support-changed')
      const currentTemporary = disk(() => lstatSync(temporary), 'Skill temporary file is unavailable.')
      assertPrivateFile(currentTemporary)
      if (!sameIdentity(currentTemporary, temporaryStat)) throw io('Skill temporary file changed.')
      disk(() => renameSync(temporary, skillPath), 'SKILL.md could not be published.')
      published = true
      try {
        syncDirectory(bundle)
      } catch {
        throw new MemoryError('memory/io', 'SKILL.md was published but durability could not be confirmed.', { published: true })
      }
    } finally {
      if (!published) cleanupFile(temporary, temporaryStat, rootPath, rootIdentity, bundle, bundleIdentity)
    }
    return {
      name,
      path: skillPath,
      text,
      hash: hash(text),
      previousHash: beforeHash,
      bytes: proposed.bytes,
    }
  })
}

export function readSkillFile(options = {}) {
  checkPlatform()
  const { root, name } = options ?? {}
  if (typeof name !== 'string' || name.length < 2 || name.length > 64 || !SKILL_NAME_PATTERN.test(name)) {
    throw io('Skill name is invalid.')
  }
  const rootPath = prepareExistingRoot(root)
  const bundle = join(rootPath, name)
  let bundleStat
  try {
    bundleStat = lstatSync(bundle)
  } catch {
    throw io('Skill bundle is unavailable.')
  }
  if (!bundleStat.isDirectory()) throw io('Skill bundle is unavailable.')
  assertPrivateDirectory(bundleStat)
  let text
  try {
    text = readPrivateText(join(bundle, 'SKILL.md'), MAX_SKILL_BYTES)
  } catch {
    throw io('SKILL.md could not be read safely.')
  }
  return { text, hash: hash(text) }
}

/**
 * Read a whole published bundle exactly, for approval/reconciliation of a
 * create: SKILL.md first, then support documents sorted by path. The same
 * paths, modes, link checks and byte bounds used before publication apply.
 * Missing or changed bundles are skill/conflict; unsafe files are memory/io.
 */
export function readSkillTree(options = {}) {
  checkPlatform()
  const { root, name } = options ?? {}
  if (typeof name !== 'string' || name.length < 2 || name.length > 64 || !SKILL_NAME_PATTERN.test(name)) {
    throw io('Skill name is invalid.')
  }
  const rootPath = prepareExistingRoot(root)
  const bundle = join(rootPath, name)
  let bundleStat
  try {
    bundleStat = lstatSync(bundle)
  } catch (error) {
    if (error.code === 'ENOENT') throw conflict('The skill bundle no longer exists.', 'missing')
    throw io('Skill bundle is unavailable.')
  }
  if (!bundleStat.isDirectory()) throw conflict('The skill bundle is no longer a directory.', 'not-directory')
  assertPrivateDirectory(bundleStat)
  const skillPath = join(bundle, 'SKILL.md')
  let skillStat
  try {
    skillStat = lstatSync(skillPath)
  } catch (error) {
    if (error.code === 'ENOENT') throw conflict('The skill has no SKILL.md.', 'missing')
    throw io('SKILL.md is unavailable.')
  }
  if (!skillStat.isFile()) throw conflict('SKILL.md is no longer a regular file.', 'not-file')
  assertPrivateFile(skillStat)
  try {
    assertBundleLayout(bundle, { allowTemps: false })
  } catch (error) {
    if (error instanceof MemoryError && error.code === 'memory/io') throw error
    throw conflict('The skill bundle no longer matches a supported tree.', 'tree-changed')
  }
  let support
  try {
    support = readSupportTree(bundle)
  } catch (error) {
    if (error instanceof MemoryError && error.code === 'memory/io') throw error
    throw conflict('Skill support files are no longer a supported tree.', 'tree-changed')
  }
  let text
  try {
    text = readPrivateText(skillPath, MAX_SKILL_BYTES)
  } catch {
    throw conflict('SKILL.md could not be read as a complete bundle document.', 'tree-changed')
  }
  const files = [{ path: 'SKILL.md', text, hash: hash(text) }]
  let bytes = Buffer.byteLength(text, 'utf8')
  for (const doc of support) {
    files.push({ path: doc.path, text: doc.content, hash: hash(doc.content) })
    bytes += Buffer.byteLength(doc.content, 'utf8')
  }
  return { name, files, bytes }
}
