import { Config, readConfig, targetPolicy } from './config.js';
import { TARGETS } from './core/engine.js';
import { isAbsolute, join } from 'node:path';
import { MemoryError, publicError } from './core/errors.js';
import { FileStore, resolveStorageRoot } from './core/store.js';
import * as skillModule from './core/skills.js';
import { createMemoryMutation } from './host/mutations.js';
import { createNotifications } from './host/notify.js';
import { createPending } from './host/pending.js';
import { registerMemoryPrompt } from './host/prompt.js';
import { createReview } from './host/review/index.js';
import { registerMemoryRoutes } from './host/routes.js';
import { memoryToolDefinition } from './host/tool.js';

export { Config };
export const inject = ['tools', 'systemPrompt'];

export function apply(ctx, config) {
  const getConfig = () => readConfig(config);
  const initial = getConfig();
  const targets = initial.enabled ? TARGETS.filter(target => initial[target + 'Enabled']) : [];
  let store, notifications, pending;
  const profile = ctx.get('profileContext');
  let skillsRoot;
  if (profile?.home) { try { skillsRoot = skillModule.resolveSkillsRoot({ dshHome: profile.home }); } catch { /* closed until the root exists */ } }
  if (targets.length) {
    try {
      const root = resolveStorageRoot({ storageDir: initial.storageDir, profileDir: profile?.dir });
      store = new FileStore(root, target => targetPolicy(config, target));
    } catch (error) {
      ctx.logger.warn('dsh-memory unavailable: ' + publicError(error).message);
    }
  }
  if (!store) return;
  const skills = createSkillBridge(ctx, skillsRoot);
  try {
    notifications = createNotifications(store.root);
    pending = createPending({
      store, getConfig,
      onApplied: summary => notifications.publish({ applied: summarySummary(summary), staged: {} }),
      onStaged: summary => notifications.publish({ applied: {}, staged: summarySummary(summary) }),
      skillsRoot, skills: skillModule, checkSkillScope: skills.checkTarget,
    });
  } catch (error) {
    ctx.logger.warn('dsh-memory approval queue unavailable: ' + publicError(error).code);
  }
  const mutate = createMemoryMutation({ store, getConfig, stage: pending && (proposal => pending.stageMemory(proposal)) });
  ctx.tools.register(memoryToolDefinition({ store, getConfig, mutate, targets }));
  registerMemoryPrompt(ctx, store, targets);
  const review = createReview({ ctx, store, pending, notifications, getConfig, skills });
  ctx.on('session/event', (session, event) => { try { review.onEvent(session, event); } catch { /* never throw into the session */ } });
  ctx.on('loader/volatile-update', () => review.configChanged());
  ctx.on('session/disposed', session => review.sessionDisposed(session.id));
  ctx.effect(() => () => review.dispose(), 'dsh-memory: review disposal');
  const reviewService = { status: () => review.status(), runNow: id => review.runNow(id) };
  ctx.inject(['connection'], scope => registerMemoryRoutes(scope, { store, pending, getConfig, notifications, review: reviewService }),
    'dsh-memory: owner routes');
}

function summarySummary(summary) {
  const bucket = summary?.kind === 'memory' ? 'memoryBatches' : 'skillBatches';
  return { [bucket]: 1 };
}

function createSkillBridge(ctx, root) {
  const unavailable = () => new MemoryError('memory/unavailable', 'The originating skill catalog is unavailable.');

  async function catalog(sessionId, signal) {
    if (!root) throw unavailable();
    const agent = ctx.get('agents')?.get(sessionId);
    const directory = ctx.get('workingDirectory');
    const registry = ctx.get('skills');
    if (!agent || !directory || !registry) throw unavailable();
    const cwd = await directory.ensure(agent, signal);
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw unavailable();
    const result = await registry.snapshot({ cwd, scope: agent, signal });
    signal?.throwIfAborted();
    if (!result.complete || ctx.get('agents')?.get(sessionId) !== agent) throw unavailable();
    return { cwd, rows: result.skills };
  }

  return {
    catalog,
    async checkTarget({ action, name, sessionId, originCwd, signal }) {
      const { cwd, rows } = await catalog(sessionId, signal);
      if (cwd !== originCwd) throw unavailable();
      const winner = rows.find(skill => skill.name === name);
      const allowed = action === 'create' ? winner === undefined : winner?.path === join(root, name, 'SKILL.md');
      if (!allowed) throw new MemoryError('skill/conflict', 'The skill is not available at the proposed destination in this session.');
    },
    read(name) {
      if (!root) return null;
      try {
        const read = skillModule.readSkillFile({ root, name });
        const parsed = skillModule.parseSkillDocument(read.text);
        return { text: read.text, hash: read.hash, locked: parsed.locked === true };
      } catch { return null; }
    },
  };
}