import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { MemoryError } from '../../core/errors.js';
import { WARM_SKILLS_DISABLED } from './prompt.js';

const reviewTools = new Set(['memory', 'skill_read', 'skill_create', 'skill_update']);
// The warm child executes the parent's own tool definitions. They stay visible
// in the schema (that is what keeps the request prefix cacheable); dispatch is
// narrowed here to the two write surfaces plus the read-only skill loader.
const warmTools = new Set(['memory', 'skill_manage', 'skill']);
const DENIED = 'Tool unavailable to this review.';
const OVERRUN = 'Review tool call limit reached.';
const failure = (code, message) => new MemoryError(code, message);
const abortFailure = signal => signal.reason?.code === 'TIMEOUT' || signal.reason?.name === 'TimeoutError'
  ? failure('TIMEOUT', 'Review deadline elapsed.')
  : failure('ABORTED', 'Review was cancelled.');

async function dispose(handle, cancel) {
  try {
    if (cancel) handle.agent.cancel({ kind: 'parent' });
  } finally {
    await handle.dispose();
  }
}

export async function runChild({ agents, job, seed, inheritedEventCount, agentOptions, meta, signal, prompt, setup, warm = false, onStart }) {
  if (signal?.aborted) throw abortFailure(signal);
  let listener;
  const aborted = signal && new Promise((_, reject) => {
    listener = addAbortListener(signal, () => reject(abortFailure(signal)));
  });
  const race = operation => aborted ? Promise.race([operation, aborted]) : operation;
  let handle;
  let stopped = false;
  let stepLimit = false;
  let steps = 0;
  let reason;
  let error;
  try {
    await race((async () => {
      const created = await agents.create({
        sessionId: job.id, seed, inheritedEventCount, agentOptions, meta, signal,
        setup(agentCtx, agent) {
          signal?.throwIfAborted();
          if (warm) {
            const tally = job.tally;
            const max = Number.isSafeInteger(job.maxToolCalls) ? job.maxToolCalls : Infinity;
            agentCtx.tools.guard(exec => {
              if (stopped || signal?.aborted || exec.agent !== agent || !warmTools.has(exec.name)) return DENIED;
              // Reads stay available with skills off, but a write refusal must
              // match the warm prompt instead of silently disappearing.
              if (job.skillsEnabled === false && exec.name === 'skill_manage'
                && exec.arguments?.action !== 'read') return WARM_SKILLS_DISABLED;
              if (tally) {
                if (tally.toolCalls >= max) {
                  tally.error ??= 'TOOL_LIMIT';
                  return OVERRUN;
                }
                tally.toolCalls++;
              }
              return undefined;
            });
          } else {
            agentCtx.tools.restrict({ allow: [] });
            agentCtx.tools.guard(exec => stopped || signal?.aborted || exec.agent !== agent || !reviewTools.has(exec.name)
              ? DENIED : undefined);
          }
          agent.session.append('approval/policy', { policy: 'never' });
          if (agentOptions?.provider && agentOptions.model) {
            const { provider, model, reasoningEffort } = agentOptions;
            // Options are only a fallback; the seed may already select the parent's route.
            agent.model.select({ provider, model, reasoningEffort });
          }
          agentCtx.on('agent/pre-step', async (_, next) => {
            if (signal?.aborted) return { kind: 'reject' };
            if (steps >= job.maxSteps) {
              stepLimit = true;
              return { kind: 'reject' };
            }
            const decision = await next();
            if (decision.kind === 'enter') steps++;
            return decision;
          });
          agentCtx.on('session/event', (session, event) => {
            if (session === agent.session && event.type === 'turn/end') reason = event.data.reason;
          });
          return setup?.(agentCtx, agent);
        },
      });
      if (signal?.aborted) {
        // A provider which ignored creation cancellation can still publish late.
        void dispose(created, true).catch(() => {});
        throw abortFailure(signal);
      }
      handle = created;
    })());
    onStart?.(handle);
    if (signal?.aborted) throw abortFailure(signal);
    handle.agent.followup(typeof prompt === 'string' ? {
      id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: prompt }],
    } : prompt);
    await race(handle.agent.whenIdle());
    if (stepLimit) error = failure('STEP_LIMIT', 'Review step budget exhausted.');
    else if (reason?.kind === 'max-tokens') error = failure('MAX_TOKENS', 'Review output budget exhausted.');
    else if (reason?.kind === 'error' && (reason.error.code === 'HTTP_429' || reason.error.status === 429)) {
      error = failure('RATE_LIMIT', 'Review provider rate-limited the request.');
    } else if (reason && reason.kind !== 'completed') error = failure('REVIEW_FAILED', 'Review turn did not complete.');
  } catch {
    error = handle ? failure('REVIEW_FAILED', 'Review child could not run.') : failure('CREATE_FAILED', 'Review child could not be created.');
  } finally {
    stopped = true;
    if (handle) {
      try {
        await race(dispose(handle, signal?.aborted));
      } catch {
        error ??= failure('REVIEW_FAILED', 'Review child disposal failed.');
      }
    }
    listener?.[Symbol.dispose]();
  }
  if (signal?.aborted) throw abortFailure(signal);
  if (error) throw error;
}
