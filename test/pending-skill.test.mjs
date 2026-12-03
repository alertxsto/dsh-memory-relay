import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { MemoryError } from '../lib/core/errors.js'
import { makeSkillRecord } from '../lib/core/pending.js'
import * as skillsModule from '../lib/core/skills.js'
import { FileStore, hash } from '../lib/core/store.js'
import { createPending } from '../lib/host/pending.js'

const put = (path, text) => fs.writeFileSync(path, text, { mode: 0o600 })
const GUIDE = '# Guide\n\nSupporting reference notes for the workflow.\n'
const BODY = '# Example skill\n\n## Procedure\n\n1. Do the first step.\n2. Do the second step.\n3. Verify the result.\n'

function skillMarkdown({ name = 'example-skill', description = 'A reusable example workflow.', body = BODY, locked = false } = {}) {
  const lines = ['---', 'name: ' + name, 'description: ' + description]
  if (locked) lines.push('metadata:', '  dsh:', '    locked: true')
  lines.push('---', '', body, '')
  return lines.join('\n')
}

function makeFixture(t, options = {}) {
  const scratch = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'dsh-memory-pending-skill-'))
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }))
  const home = join(scratch, 'home')
  fs.mkdirSync(home, { mode: 0o700 })
  const root = join(scratch, 'memories')
  const config = {
    enabled: true, memoryEnabled: true, userEnabled: true, memoryCharLimit: 400,
    userCharLimit: 400, securityScan: true, maxPending: 20, writeApproval: true, reviewSkillsEnabled: true,
  }
  const store = new FileStore(root, () => ({ enabled: true, limit: 400, scan: true }))
  const skillsRoot = skillsModule.resolveSkillsRoot({ dshHome: home })
  const skills = { ...skillsModule }
  const events = []
  const originCwd = join(scratch, 'project')
  const pending = createPending({
    store, getConfig: () => ({ ...config }), skillsRoot, skills,
    onStaged: (summary) => events.push(['staged', summary]),
    onApplied: (summary) => events.push(['applied', summary]),
    ...options,
  })
  const pendingDirectory = join(root, 'pending')
  return {
    scratch, home, root, config, store, skillsRoot, skills, events, originCwd, pending, pendingDirectory,
    record: (id) => join(pendingDirectory, id + '.json'),
    bundle: (name = 'example-skill') => join(skillsRoot, name),
  }
}

const createRequest = (fixture, { name = 'example-skill', content = skillMarkdown(), files = [] } = {}) => ({
  action: 'create', name, originCwd: fixture.originCwd, sessionId: 'session-a',
  authored: { content, ...(files.length ? { files } : {}) },
})

async function existingSkill(fixture, { name = 'example-skill', content = skillMarkdown(), guide = GUIDE } = {}) {
  const docs = [{ path: 'SKILL.md', content }]
  if (guide !== null) docs.push({ path: 'references/guide.md', content: guide })
  return skillsModule.createSkill({ root: fixture.skillsRoot, name, docs })
}

test('skill records round trip through strict JSON with an owner-only per-file diff', async (t) => {
  const fixture = makeFixture(t)
  const content = skillMarkdown()
  const staged = await fixture.pending.stageSkill(createRequest(fixture, {
    files: [{ path: 'references/guide.md', content: GUIDE }],
  }))
  assert.match(staged.id, /^\d{8}T\d{6}Z-[a-f0-9]{6}$/)
  assert.deepEqual(staged, {
    id: staged.id, kind: 'skill', createdAt: staged.createdAt, source: 'review',
    name: 'example-skill', summary: 'Proposed new skill example-skill',
  })
  assert.deepEqual(await fixture.pending.list(), [staged])
  assert.doesNotMatch(JSON.stringify(staged), /Procedure|references\/guide|\.md/)
  assert.equal(fs.statSync(fixture.record(staged.id)).mode & 0o7777, 0o600)

  const stored = JSON.parse(fs.readFileSync(fixture.record(staged.id), 'utf8'))
  assert.deepEqual(Object.keys(stored).sort(), [
    'approval', 'createdAt', 'id', 'kind', 'sessionId', 'skill', 'source', 'summary',
  ])
  assert.equal(stored.sessionId, 'session-a')
  assert.equal(stored.summary, 'Proposed new skill example-skill')
  assert.deepEqual(Object.keys(stored.skill).sort(), ['action', 'files', 'name', 'originCwd'])
  assert.equal(stored.skill.originCwd, fixture.originCwd)
  assert.deepEqual(stored.skill.files, [
    { path: 'SKILL.md', beforeHash: null, beforeText: null, afterHash: hash(content), afterText: content },
    { path: 'references/guide.md', beforeHash: null, beforeText: null, afterHash: hash(GUIDE), afterText: GUIDE },
  ])

  const detail = await fixture.pending.detail(staged.id)
  assert.equal(detail.state, 'pending')
  assert.equal(detail.alreadyApplied, false)
  assert.equal(detail.sessionId, 'session-a')
  assert.deepEqual(detail.skill.files, stored.skill.files)
  assert.equal(Object.hasOwn(detail.skill, 'originCwd'), false)
  const rendered = JSON.stringify(detail)
  assert.equal(rendered.includes(fixture.scratch), false)
  assert.equal(rendered.includes(fixture.originCwd), false)
  assert.equal(fixture.events.length, 1)
  assert.equal(fixture.events[0][0], 'staged')

  // The exact JSON shape survives a decode/encode cycle without normalization.
  assert.equal(fs.readFileSync(fixture.record(staged.id), 'utf8'), JSON.stringify(stored) + '\n')
})

test('create and update shapes are validated strictly at staging and on decode', async (t) => {
  const fixture = makeFixture(t)
  const invalidRequests = [
    { action: 'create', name: 'Bad Name', authored: { content: skillMarkdown({ name: 'Bad Name' }) } },
    { action: 'create', name: 'example-skill', authored: { content: skillMarkdown(), files: [{ path: '/tmp/guide.md', content: GUIDE }] } },
    { action: 'create', name: 'example-skill', authored: { content: skillMarkdown(), files: [{ path: 'references/../guide.md', content: GUIDE }] } },
    { action: 'create', name: 'example-skill', authored: { content: skillMarkdown(), files: [{ path: 'docs/guide.md', content: GUIDE }] } },
    { action: 'create', name: 'example-skill', authored: { content: skillMarkdown(), files: Array.from({ length: 4 }, (_, i) => ({ path: 'references/g' + i + '.md', content: GUIDE })) } },
    { action: 'create', name: 'example-skill', authored: { content: skillMarkdown({ name: 'other-name' }) } },
    { action: 'create', name: 'example-skill', authored: {} },
    { action: 'update', name: 'example-skill', authored: { content: skillMarkdown(), files: [] } },
    { action: 'replace', name: 'example-skill', authored: { content: skillMarkdown() } },
  ]
  for (const request of invalidRequests) {
    await assert.rejects(fixture.pending.stageSkill({ ...request, originCwd: fixture.originCwd, sessionId: 'session-a' }),
      { code: 'memory/invalid-request' }, JSON.stringify(request))
  }
  await assert.rejects(fixture.pending.stageSkill({ ...createRequest(fixture, { name: 'relative-origin' }), originCwd: 'project' }),
    { code: 'memory/invalid-request' })
  await assert.rejects(fixture.pending.stageSkill({
    ...createRequest(fixture), originCwd: undefined,
  }), { code: 'memory/invalid-request' })

  // Updates require an existing unlocked bundle; there is no create fallback.
  await assert.rejects(fixture.pending.stageSkill({
    action: 'update', name: 'missing-skill', originCwd: fixture.originCwd, sessionId: 'session-a',
    authored: { content: skillMarkdown({ name: 'missing-skill' }) },
  }), { code: 'skill/conflict' })

  const before = { text: skillMarkdown(), hash: hash(skillMarkdown()) }
  assert.throws(() => makeSkillRecord({
    action: 'update', name: 'example-skill', originCwd: fixture.originCwd, before,
    docs: [{ path: 'SKILL.md', content: skillMarkdown() }, { path: 'references/guide.md', content: GUIDE }],
  }), { code: 'memory/invalid-request' })
  assert.throws(() => makeSkillRecord({
    action: 'update', name: 'example-skill', originCwd: fixture.originCwd,
    before: { text: before.text, hash: before.hash.toUpperCase() }, docs: [{ path: 'SKILL.md', content: skillMarkdown() }],
  }), { code: 'memory/invalid-request' })
  assert.throws(() => makeSkillRecord({
    action: 'create', name: 'example-skill', originCwd: 'not-absolute',
    docs: [{ path: 'SKILL.md', content: skillMarkdown() }],
  }), { code: 'memory/invalid-request' })

  // Forged skill records never decode, list, detail or approve.
  const staged = await fixture.pending.stageSkill(createRequest(fixture, {
    files: [{ path: 'references/guide.md', content: GUIDE }],
  }))
  const path = fixture.record(staged.id)
  const original = fs.readFileSync(path, 'utf8')
  const rewrite = (change) => {
    const value = JSON.parse(original)
    change(value)
    return JSON.stringify(value)
  }
  const corruptions = [
    rewrite((value) => { value.skill.files[0].beforeHash = hash('previous') }),
    rewrite((value) => { value.skill.files[1].beforeText = 'previous' }),
    rewrite((value) => { value.skill.files[1].path = 'SKILL.md' }),
    rewrite((value) => { value.skill.files[1].path = '../guide.md' }),
    rewrite((value) => { value.skill.files[0].afterHash = value.skill.files[0].afterHash.toUpperCase() }),
    rewrite((value) => { value.skill.files[0].afterText += 'x' }),
    rewrite((value) => { value.skill.name = 'Other Name' }),
    rewrite((value) => { value.skill.originCwd = 'relative/path' }),
    rewrite((value) => { value.summary = 'Custom summary' }),
    rewrite((value) => { value.skill.files = value.skill.files.slice(0, 1) }).replace('"afterText"',
      '"beforeHash":"' + 'a'.repeat(64) + '","beforeText":"x","afterText"').slice(0, -2) + '}',
  ]
  for (const raw of corruptions) {
    fs.chmodSync(path, 0o600)
    put(path, raw)
    assert.equal((await fixture.pending.list())[0]?.kind, 'corrupt', raw)
    await assert.rejects(fixture.pending.detail(staged.id), { code: 'memory/io' })
    await assert.rejects(fixture.pending.decide(staged.id, 'approve'), { code: 'memory/io' })
    assert.equal(fs.readFileSync(path, 'utf8'), raw)
    assert.equal(fs.existsSync(fixture.bundle()), false)
  }
})

test('an update detail shows the exact per-file before/after and publishes only SKILL.md', async (t) => {
  const fixture = makeFixture(t)
  await existingSkill(fixture)
  const current = skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' })
  const next = skillMarkdown({
    description: 'An updated reusable workflow.',
    body: '# Example skill\n\n## Procedure\n\n1. Do the revised first step.\n2. Do the revised second step.\n3. Verify the revised result.\n',
  })
  const staged = await fixture.pending.stageSkill({
    action: 'update', name: 'example-skill', originCwd: fixture.originCwd, sessionId: 'session-a',
    authored: { content: next }, before: { text: current.text, hash: current.hash },
  })
  assert.equal(staged.summary, 'Proposed update to skill example-skill')

  const detail = await fixture.pending.detail(staged.id)
  assert.equal(detail.state, 'pending')
  assert.equal(detail.skill.action, 'update')
  assert.deepEqual(detail.skill.files, [{
    path: 'SKILL.md', beforeHash: current.hash, beforeText: current.text,
    afterHash: hash(next), afterText: next,
  }])
  assert.equal(JSON.stringify(detail).includes(fixture.scratch), false)

  const applied = await fixture.pending.decide(staged.id, 'approve')
  assert.equal(applied.applied, true)
  assert.equal(applied.cleanupPending, false)
  assert.equal(skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' }).text, next)
  assert.equal(fs.readFileSync(join(fixture.bundle(), 'references/guide.md'), 'utf8'), GUIDE)
  assert.deepEqual(await fixture.pending.list(), [])
  assert.equal(fs.existsSync(fixture.record(staged.id)), false)
  assert.deepEqual(fixture.events.map(([event]) => event), ['staged', 'applied'])

  // A caller-supplied before snapshot is only a pinned check, not trusted bytes.
  const stale = await fixture.pending.stageSkill({
    action: 'update', name: 'example-skill', originCwd: fixture.originCwd, sessionId: 'session-a',
    authored: { content: skillMarkdown({ description: 'Another workflow.' }) }, before: { text: current.text, hash: current.hash },
  }).catch((error) => error)
  assert.equal(stale.code, 'skill/conflict')
})

test('destination existence, empty directory and lock state refuse create proposals', async (t) => {
  const fixture = makeFixture(t)
  fs.mkdirSync(fixture.bundle(), { mode: 0o700 })
  await assert.rejects(fixture.pending.stageSkill(createRequest(fixture)), { code: 'skill/conflict' })
  assert.deepEqual(await fixture.pending.list(), [])
  fs.rmdirSync(fixture.bundle())

  await existingSkill(fixture)
  await assert.rejects(fixture.pending.stageSkill(createRequest(fixture)), { code: 'skill/conflict' })
  assert.deepEqual(await fixture.pending.list(), [])

  // A locked current SKILL.md cannot be updated.
  const lockedName = 'locked-skill'
  const locked = skillMarkdown({ name: lockedName, locked: true })
  fs.mkdirSync(fixture.bundle(lockedName), { mode: 0o700 })
  put(join(fixture.bundle(lockedName), 'SKILL.md'), locked)
  await assert.rejects(fixture.pending.stageSkill({
    action: 'update', name: lockedName, originCwd: fixture.originCwd, sessionId: 'session-a',
    authored: { content: skillMarkdown({ name: lockedName, description: 'Updated.' }) },
  }), { code: 'skill/conflict' })

  // A destination that appears after staging conflicts at inspection/approval.
  const lateName = 'late-skill'
  const late = await fixture.pending.stageSkill(createRequest(fixture, {
    name: lateName, content: skillMarkdown({ name: lateName }),
  }))
  fs.mkdirSync(fixture.bundle(lateName), { mode: 0o700 })
  assert.equal((await fixture.pending.detail(late.id)).state, 'conflict')
  await assert.rejects(fixture.pending.decide(late.id, 'approve'), { code: 'skill/conflict' })
  assert.deepEqual(await fixture.pending.list(), [late])
  await fixture.pending.decide(late.id, 'reject')
})

test('a changed SKILL.md hash conflicts at inspection and approval and keeps the record', async (t) => {
  const fixture = makeFixture(t)
  await existingSkill(fixture)
  const current = skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' })
  const next = skillMarkdown({ description: 'First proposed update.' })
  const staged = await fixture.pending.stageSkill({
    action: 'update', name: 'example-skill', originCwd: fixture.originCwd, sessionId: 'session-a',
    authored: { content: next },
  })
  const external = skillMarkdown({ description: 'Externally changed workflow.' })
  put(join(fixture.bundle(), 'SKILL.md'), external)

  assert.equal((await fixture.pending.detail(staged.id)).state, 'conflict')
  await assert.rejects(fixture.pending.decide(staged.id, 'approve'), { code: 'skill/conflict' })
  assert.deepEqual(await fixture.pending.list(), [staged])
  assert.equal(fs.readFileSync(join(fixture.bundle(), 'SKILL.md'), 'utf8'), external)
  assert.equal(fs.existsSync(fixture.record(staged.id)), true)

  const rejected = await fixture.pending.decide(staged.id, 'reject')
  assert.equal(rejected.applied, false)
  assert.equal(rejected.dismissed, false)
  assert.equal(fs.readFileSync(join(fixture.bundle(), 'SKILL.md'), 'utf8'), external)
  assert.deepEqual(await fixture.pending.list(), [])
})

test('config opt-out stops approval but keeps the record; re-enabling allows it', async (t) => {
  const fixture = makeFixture(t)
  const staged = await fixture.pending.stageSkill(createRequest(fixture))
  fixture.config.reviewSkillsEnabled = false
  const detail = await fixture.pending.detail(staged.id)
  assert.equal(detail.state, 'unavailable')
  assert.equal(detail.error.code, 'skill/conflict')
  assert.deepEqual(await fixture.pending.list(), [staged])
  await assert.rejects(fixture.pending.decide(staged.id, 'approve'), { code: 'skill/conflict' })
  assert.equal(fs.existsSync(fixture.bundle()), false)
  assert.equal(fs.existsSync(fixture.record(staged.id)), true)

  fixture.config.reviewSkillsEnabled = true
  assert.equal((await fixture.pending.decide(staged.id, 'approve')).applied, true)
  assert.deepEqual(await fixture.pending.list(), [])
  assert.deepEqual(skillsModule.readSkillTree({ root: fixture.skillsRoot, name: 'example-skill' }).files.map((file) => file.path), ['SKILL.md'])
})

test('a create publishes the exact tree, removes the record and notifies once', async (t) => {
  const fixture = makeFixture(t)
  const content = skillMarkdown()
  const staged = await fixture.pending.stageSkill(createRequest(fixture, {
    files: [{ path: 'references/guide.md', content: GUIDE }, { path: 'examples/run.md', content: '# Run\n\nRun it.\n' }],
  }))
  const result = await fixture.pending.decide(staged.id, 'approve')
  assert.deepEqual(result, { id: staged.id, action: 'approve', applied: true, alreadyApplied: false, cleanupPending: false })
  const bundle = fixture.bundle()
  assert.equal(fs.statSync(bundle).mode & 0o7777, 0o700)
  assert.equal(fs.statSync(join(bundle, 'SKILL.md')).mode & 0o7777, 0o600)
  assert.equal(fs.statSync(join(bundle, 'references', 'guide.md')).mode & 0o7777, 0o600)
  assert.equal(fs.statSync(join(bundle, 'examples', 'run.md')).mode & 0o7777, 0o600)
  assert.equal(skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' }).text, content)
  assert.equal(fs.readFileSync(join(bundle, 'references', 'guide.md'), 'utf8'), GUIDE)
  assert.deepEqual(await fixture.pending.list(), [])
  assert.equal(fs.existsSync(fixture.record(staged.id)), false)
  assert.deepEqual(fixture.events.map(([event, summary]) => [event, summary.name ?? summary.target]), [
    ['staged', 'example-skill'], ['applied', 'example-skill'],
  ])
  await assert.rejects(fixture.pending.decide(staged.id, 'approve'), { code: 'memory/pending-not-found' })
})

test('reject removes only the record and never writes skill files', async (t) => {
  const fixture = makeFixture(t)
  const create = await fixture.pending.stageSkill(createRequest(fixture))
  const rejectedCreate = await fixture.pending.decide(create.id, 'reject')
  assert.deepEqual(rejectedCreate, { id: create.id, action: 'reject', applied: false, alreadyApplied: false, dismissed: false })
  assert.equal(fs.existsSync(fixture.bundle()), false)
  assert.deepEqual(await fixture.pending.list(), [])
  assert.deepEqual(fixture.events.map(([event]) => event), ['staged'])

  await existingSkill(fixture)
  const current = skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' })
  const update = await fixture.pending.stageSkill({
    action: 'update', name: 'example-skill', originCwd: fixture.originCwd, sessionId: 'session-a',
    authored: { content: skillMarkdown({ description: 'Proposed but rejected.' }) },
  })
  await fixture.pending.decide(update.id, 'reject')
  assert.equal(skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' }).hash, current.hash)
  assert.deepEqual(await fixture.pending.list(), [])
})

test('known failures keep the record; ambiguous post-publish failures reconcile without replay', async (t) => {
  const fixture = makeFixture(t)
  fixture.skills.createSkill = async () => { throw new MemoryError('skill/invalid', 'synthetic validation failure') }
  const known = await fixture.pending.stageSkill(createRequest(fixture))
  await assert.rejects(fixture.pending.decide(known.id, 'approve'), { code: 'memory/invalid-request' })
  assert.deepEqual(await fixture.pending.list(), [known])
  assert.equal(fs.existsSync(fixture.bundle()), false)

  const ambiguousFixture = makeFixture(t)
  const ambiguous = await ambiguousFixture.pending.stageSkill(createRequest(ambiguousFixture, {
    files: [{ path: 'references/guide.md', content: GUIDE }],
  }))
  let calls = 0
  ambiguousFixture.skills.createSkill = async (...args) => {
    calls++
    await skillsModule.createSkill(...args)
    throw new MemoryError('memory/io', 'synthetic post-publication failure', { published: true })
  }
  await assert.rejects(ambiguousFixture.pending.decide(ambiguous.id, 'approve'), (error) => {
    assert.equal(error.code, 'skill/conflict')
    assert.deepEqual(error.details, { alreadyApplied: true })
    return true
  })
  assert.equal(calls, 1)
  assert.deepEqual(await ambiguousFixture.pending.list(), [ambiguous])
  assert.deepEqual(skillsModule.readSkillTree({ root: ambiguousFixture.skillsRoot, name: 'example-skill' }).files.map((file) => file.path),
    ['SKILL.md', 'references/guide.md'])
  const reconciled = await ambiguousFixture.pending.detail(ambiguous.id)
  assert.equal(reconciled.state, 'alreadyApplied')
  assert.equal(reconciled.alreadyApplied, true)
  ambiguousFixture.config.reviewSkillsEnabled = false
  await assert.rejects(ambiguousFixture.pending.decide(ambiguous.id, 'approve'), { code: 'skill/conflict', details: { alreadyApplied: true } })
  ambiguousFixture.config.reviewSkillsEnabled = true
  await assert.rejects(ambiguousFixture.pending.decide(ambiguous.id, 'approve'), { code: 'skill/conflict', details: { alreadyApplied: true } })
  assert.equal(calls, 1)
  const dismissed = await ambiguousFixture.pending.decide(ambiguous.id, 'reject')
  assert.equal(dismissed.dismissed, true)
  assert.deepEqual(await ambiguousFixture.pending.list(), [])
  assert.equal(fs.existsSync(ambiguousFixture.bundle()), true)
})

test('update publication failures reconcile by the exact recorded SKILL.md hash', async (t) => {
  const fixture = makeFixture(t)
  await existingSkill(fixture)
  const current = skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' })
  const next = skillMarkdown({ description: 'Published update.' })
  const staged = await fixture.pending.stageSkill({
    action: 'update', name: 'example-skill', originCwd: fixture.originCwd, sessionId: 'session-a',
    authored: { content: next },
  })
  let calls = 0
  fixture.skills.updateSkill = async (...args) => {
    calls++
    await skillsModule.updateSkill(...args)
    throw new MemoryError('memory/io', 'synthetic post-publication failure', { published: true })
  }
  await assert.rejects(fixture.pending.decide(staged.id, 'approve'), { code: 'skill/conflict', details: { alreadyApplied: true } })
  assert.equal(calls, 1)
  assert.equal(skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' }).text, next)
  assert.equal(skillsModule.readSkillFile({ root: fixture.skillsRoot, name: 'example-skill' }).hash, hash(next))
  assert.equal(fs.readFileSync(join(fixture.bundle(), 'references/guide.md'), 'utf8'), GUIDE)
  assert.equal(current.hash !== hash(next), true)
  assert.deepEqual(await fixture.pending.list(), [staged])
})

test('owner-facing list, detail and errors never expose absolute origin or root paths', async (t) => {
  const fixture = makeFixture(t)
  const staged = await fixture.pending.stageSkill(createRequest(fixture))
  const list = JSON.stringify(await fixture.pending.list())
  const detail = JSON.stringify(await fixture.pending.detail(staged.id))
  for (const rendered of [list, detail]) {
    assert.equal(rendered.includes(fixture.scratch), false)
    assert.equal(rendered.includes(fixture.originCwd), false)
    assert.equal(rendered.includes(fixture.skillsRoot), false)
    assert.doesNotMatch(rendered, /originCwd|originCwd"/)
  }
  await fixture.pending.decide(staged.id, 'reject')
  fs.mkdirSync(fixture.bundle(), { mode: 0o700 })
  const conflictError = await fixture.pending.stageSkill(createRequest(fixture)).catch((error) => error)
  assert.equal(conflictError.code, 'skill/conflict')
  assert.equal(conflictError.message.includes(fixture.scratch), false)
  assert.equal(conflictError.message.includes(fixture.skillsRoot), false)
})

test('concurrent approvals publish once and the loser sees a missing record', async (t) => {
  const fixture = makeFixture(t)
  const staged = await fixture.pending.stageSkill(createRequest(fixture))
  const results = await Promise.allSettled([
    fixture.pending.decide(staged.id, 'approve'),
    fixture.pending.decide(staged.id, 'approve'),
  ])
  const fulfilled = results.filter((result) => result.status === 'fulfilled')
  const rejected = results.filter((result) => result.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(fulfilled[0].value.applied, true)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].reason.code, 'memory/pending-not-found')
  assert.deepEqual(await fixture.pending.list(), [])
  assert.equal(fixture.events.filter(([event]) => event === 'applied').length, 1)
  assert.deepEqual(skillsModule.readSkillTree({ root: fixture.skillsRoot, name: 'example-skill' }).files.map((file) => file.path), ['SKILL.md'])
})
test('skill staging fails closed when no verified root or adapter is configured', async (t) => {
  const fixture = makeFixture(t, { skillsRoot: undefined, skills: undefined })
  await assert.rejects(fixture.pending.stageSkill(createRequest(fixture)), { code: 'memory/unavailable' })
  assert.deepEqual(await fixture.pending.list(), [])
  const noRoot = makeFixture(t, { skillsRoot: undefined })
  await assert.rejects(noRoot.pending.stageSkill(createRequest(noRoot)), { code: 'memory/unavailable' })
  assert.deepEqual(await noRoot.pending.list(), [])
  const noModule = makeFixture(t, { skills: undefined })
  await assert.rejects(noModule.pending.stageSkill(createRequest(noModule)), { code: 'memory/unavailable' })
  assert.deepEqual(await noModule.pending.list(), [])
})

test('skill staging honors the shared capacity and abort-safe synchronous guards', async (t) => {
  const fixture = makeFixture(t)
  fixture.config.maxPending = 1
  const first = await fixture.pending.stageSkill(createRequest(fixture))
  await assert.rejects(fixture.pending.stageSkill(
    createRequest(fixture, { name: 'second-skill', content: skillMarkdown({ name: 'second-skill' }) }),
  ), { code: 'memory/queue-full' })
  assert.deepEqual(await fixture.pending.list(), [first])

  await fixture.pending.decide(first.id, 'reject')
  const controller = new AbortController()
  let guardChecks = 0
  await assert.rejects(fixture.pending.stageSkill({
    ...createRequest(fixture), signal: controller.signal,
    guard() { if (++guardChecks === 2) controller.abort(new Error('internal abort reason')) },
  }), { name: 'AbortError' })
  assert.equal(guardChecks, 2)
  assert.deepEqual(await fixture.pending.list(), [])
  await assert.rejects(fixture.pending.stageSkill({
    ...createRequest(fixture), guard: async () => {},
  }), { code: 'memory/invalid-request' })
  assert.deepEqual(await fixture.pending.list(), [])
  const afterAbort = await fixture.pending.stageSkill(createRequest(fixture))
  assert.equal(afterAbort.kind, 'skill')
})

test('skill size limits reject staging and forged oversized records', async (t) => {
  const fixture = makeFixture(t)
  const oversizedSkill = skillMarkdown({ body: '# Big\n\n' + 'x'.repeat(skillsModule.MAX_SKILL_BYTES) })
  assert.equal(Buffer.byteLength(oversizedSkill) > skillsModule.MAX_SKILL_BYTES, true)
  await assert.rejects(fixture.pending.stageSkill(createRequest(fixture, { content: oversizedSkill })),
    { code: 'memory/invalid-request' })

  const oversizedSupport = '# Big\n\n' + 'x'.repeat(skillsModule.MAX_SUPPORT_BYTES)
  assert.equal(Buffer.byteLength(oversizedSupport) > skillsModule.MAX_SUPPORT_BYTES, true)
  await assert.rejects(fixture.pending.stageSkill(createRequest(fixture, {
    files: [{ path: 'references/big.md', content: oversizedSupport }],
  })), { code: 'memory/invalid-request' })
  assert.deepEqual(await fixture.pending.list(), [])
  assert.equal(fs.existsSync(fixture.bundle()), false)

  // Strict decoding enforces the same per-file byte limits on forged records.
  const staged = await fixture.pending.stageSkill(createRequest(fixture))
  const path = fixture.record(staged.id)
  const original = fs.readFileSync(path, 'utf8')
  const rewrite = (change) => {
    const value = JSON.parse(original)
    change(value)
    return JSON.stringify(value)
  }
  const hugeSupport = 'x'.repeat(skillsModule.MAX_SUPPORT_BYTES + 1)
  for (const raw of [
    rewrite((value) => {
      value.skill.files[0].afterText += 'x'.repeat(skillsModule.MAX_SKILL_BYTES)
      value.skill.files[0].afterHash = hash(value.skill.files[0].afterText)
    }),
    rewrite((value) => {
      value.skill.files.push({
        path: 'references/big.md', beforeHash: null, beforeText: null,
        afterText: hugeSupport, afterHash: hash(hugeSupport),
      })
    }),
  ]) {
    put(path, raw)
    assert.equal((await fixture.pending.list())[0]?.kind, 'corrupt')
    await assert.rejects(fixture.pending.detail(staged.id), { code: 'memory/io' })
    assert.equal(fs.readFileSync(path, 'utf8'), raw)
  }
  assert.equal(fs.existsSync(fixture.bundle()), false)
})