import { MemoryError, publicError } from '../core/errors.js';
import { REVIEW_SKILL_PROPOSAL_LIMIT, reviewSkillProposalLimit } from './tool.js';
import { SKILL_NAME_PATTERN } from '../core/skills.js';

const actions = new Set(['read', 'create', 'update']);
const HASH = /^[a-f0-9]{64}$/;
// The tool is global for the plugin lifetime; remembered reads are advisory
// freshness tokens, not state that may grow without bound.
const MAX_READS = 256;
const string = { type:'string', required:true };
const boolean = { type:'boolean', required:true };
const object = properties => ({ type:'object', additionalProperties:false, properties });
const unavailable = () => new MemoryError('memory/unavailable', 'Skill management is unavailable.');
const disabled = () => new MemoryError('memory/review-disabled', 'Skill management is disabled.');
const invalid = message => new MemoryError('skill/invalid', message ?? 'Invalid skill request.');
const conflict = () => new MemoryError('skill/conflict', 'Read the current unlocked SKILL.md before proposing an update.');

const DESCRIPTION = 'Inspect or propose reusable skills. "read" returns the current SKILL.md and its hash. "create" proposes a new skill and "update" proposes a replacement SKILL.md; both are staged for owner approval and are never installed by this call. An update requires the exact hash returned by a preceding "read" of the same skill in this session. Optional support documents belong under references/ or examples/ and are create-only. Deletion, script files and template directories are not available.';

export function renderSkillToolResult(result) {
  if (!result.success) return '[' + (result.code ?? 'memory/io') + '] ' + result.error;
  if (result.text !== undefined) return 'Hash: ' + result.hash + (result.locked ? ' (locked)' : '') + '\n\n' + result.text;
  return result.staged ? 'Skill proposal staged for owner approval; not saved.' : 'No skill change.';
}

/**
 * Registration predicate for the global tool surface. Exported so the "absent
 * while review is disabled" contract is tested directly rather than inferred
 * from the tool body, which still guards itself when called directly.
 */
export function skillToolWhen(getConfig) {
  return () => {
    try { return getConfig().reviewEnabled === true; } catch { return false; }
  };
}

/**
 * Global skill proposal tool. It is registered with a `when` condition keyed on
 * `reviewEnabled`, so every agent sees it only while review is enabled. The
 * review child reaches it through the inherited tool surface; the provenance
 * resolver attributes its staging to the parent session. Safe-mode review keeps
 * the scoped `skill_read`/`skill_create`/`skill_update` tools instead.
 */
export function skillToolDefinition({getConfig,pending,skills,defineTool,provenance,onStaged,onFailed,reviewProposalCount}) {
  const reads = new Map();
  const readKey = (sessionId, name) => sessionId + '\0' + name;
  const remember = (key, value) => {
    reads.delete(key);
    reads.set(key, value);
    if (reads.size > MAX_READS) reads.delete(reads.keys().next().value);
  };
  const provenanceFor = exec => {
    const resolved = provenance?.(exec);
    const sessionId = resolved?.sessionId ?? exec.agent?.session?.id;
    return {
      sessionId: typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined,
      // The review child and its parent both resolve to the parent session id
      // while a job is claimed, so the source is the discriminator: only a
      // review-attributed staging may feed the review tally.
      source: resolved?.source === 'review' ? 'review' : 'tool',
    };
  };

  async function scope(action, name, sessionId, signal) {
    if (typeof skills?.catalog !== 'function' || typeof skills?.checkTarget !== 'function') throw unavailable();
    const { cwd:originCwd } = await skills.catalog(sessionId, signal);
    signal?.throwIfAborted();
    await skills.checkTarget({ action, name, sessionId, originCwd, signal });
    signal?.throwIfAborted();
    return originCwd;
  }

  async function stage({action,name,content,files,sessionId,source,originCwd,before,signal}) {
    if (typeof pending?.stageSkill !== 'function') throw unavailable();
    // Warm reviews execute this global tool, so the safe path's two-proposal
    // limit has to be enforced here too. Passing it as the staging guard keeps
    // duplicate/no-op proposals consistent with the scoped safe path. Normal
    // agents have no review provenance and are never capped.
    const guard = source === 'review' ? () => {
      const count = reviewProposalCount?.(sessionId);
      if (Number.isSafeInteger(count) && count >= REVIEW_SKILL_PROPOSAL_LIMIT) throw reviewSkillProposalLimit();
    } : undefined;
    const authored = action === 'create' && files !== undefined ? {content,files} : {content};
    const staged = await pending.stageSkill({ action, name, originCwd, authored, before, skipNoop:true, sessionId, source, signal, guard });
    onStaged?.(sessionId, action, staged !== null && staged !== undefined, source);
    return staged !== null && staged !== undefined;
  }

  return defineTool({
    name:'skill_manage', description:DESCRIPTION,
    parameters:{
      action:{ ...string, enum:['read','create','update'], description:'"read" the current SKILL.md, or propose a "create"/"update".' },
      name:{ ...string, description:'Skill name: lowercase words joined by hyphens, 2-64 characters.' },
      content:{ type:'string', description:'Full SKILL.md Markdown for create/update, including YAML frontmatter.' },
      expectedHash:{ type:'string', description:'The hash returned by read; required for update.' },
      files:{ type:'array', items:object({ path:string, content:string }),
        description:'Optional support documents for create, only under references/ or examples/.' },
    },
    output:{ schema:object({ success:boolean, changed:boolean, staged:boolean,
      text:{ type:'string' }, hash:{ type:'string' }, locked:{ type:'boolean' }, code:{ type:'string' }, error:{ type:'string' } }),
    render:(_args,value) => [{ type:'text', text:renderSkillToolResult(value) }] },
    async execute(args,exec) {
      const result = { success:false, changed:false, staged:false };
      const { sessionId, source } = provenanceFor(exec);
      try {
        if (getConfig().reviewEnabled !== true) throw disabled();
        if (!actions.has(args.action)) throw invalid('Unknown skill action.');
        const { name } = args;
        if (typeof name !== 'string' || name.length < 2 || name.length > 64 || !SKILL_NAME_PATTERN.test(name)) {
          throw invalid('Invalid skill name.');
        }
        if (!sessionId) throw unavailable();
        if (args.action === 'read') {
          await scope('update', name, sessionId, exec.signal);
          const current = skills?.read?.(name);
          if (!current) throw conflict();
          remember(readKey(sessionId, name), current.hash);
          return { success:true, changed:false, staged:false,
            text:current.text, hash:current.hash, locked:current.locked === true };
        }
        if (args.action === 'update') {
          if (args.files !== undefined) throw invalid('Support documents are create-only.');
          if (typeof args.expectedHash !== 'string' || !HASH.test(args.expectedHash)) throw conflict();
          const originCwd = await scope('update', name, sessionId, exec.signal);
          const current = skills?.read?.(name);
          if (!current || current.locked === true || current.hash !== args.expectedHash
            || reads.get(readKey(sessionId, name)) !== args.expectedHash) throw conflict();
          const staged = await stage({ action:'update', name, content:args.content, sessionId, source, originCwd,
            before:{ text:current.text, hash:current.hash }, signal:exec.signal });
          return { success:true, changed:false, staged };
        }
        const originCwd = await scope('create', name, sessionId, exec.signal);
        const staged = await stage({ action:'create', name, content:args.content, files:args.files, sessionId, source, originCwd,
          signal:exec.signal });
        return { success:true, changed:false, staged };
      } catch (error) {
        if (exec.signal?.aborted || error?.name === 'AbortError') throw error;
        const { code, message } = publicError(error);
        // A review child reaches this global tool through the inherited surface;
        // its failures must feed the same tally the safe scoped tools use.
        if (source === 'review' && sessionId) onFailed?.(sessionId, code, source);
        return { ...result, code, error:message };
      }
    },
  });
}
