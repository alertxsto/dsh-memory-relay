import { TARGETS } from '../../core/engine.js';
import { MemoryError, publicError } from '../../core/errors.js';
import { SKILL_NAME_PATTERN } from '../../core/skills.js';
import { hash } from '../../core/store.js';
import { REVIEW_SKILL_PROPOSAL_LIMIT, memoryToolDefinition, reviewSkillProposalLimit } from '../tool.js';

const conflict = () => new MemoryError('skill/conflict', 'Read the current unlocked SKILL.md before proposing an update.');
const unavailable = () => new MemoryError('memory/unavailable', 'Skill proposals are unavailable.');
const add = (counts, key, amount = 1) => { counts[key] = (counts[key] ?? 0) + amount; };
const string = { type:'string', required:true };
const boolean = { type:'boolean', required:true };
const object = properties => ({ type:'object', additionalProperties:false, properties });

export function registerReviewTools({agentCtx,agent,store,getConfig,mutate,pending,skills,job,signal,guard,defineTool}) {
  const {tally, sessionId} = job;
  const revisions = new Map();
  for (const target of TARGETS) {
    try { revisions.set(target, {revision:store.read(target).revision}); }
    catch (error) { revisions.set(target, {error:publicError(error)}); }
  }

  let exhausted = false;
  function admit(exec) {
    if (exec.agent !== agent) throw new MemoryError('TOOL_SCOPE', 'Tool is restricted to its review agent.');
    const lifetime = signal && exec.signal && signal !== exec.signal ? AbortSignal.any([signal, exec.signal]) : signal ?? exec.signal;
    const overrun = () => new MemoryError('TOOL_LIMIT', 'Review tool call limit reached.');
    const check = () => {
      lifetime?.throwIfAborted();
      if (exhausted) throw overrun();
      guard?.();
      lifetime?.throwIfAborted();
    };
    check();
    if (tally.toolCalls >= job.maxToolCalls) {
      exhausted = true;
      tally.error = 'TOOL_LIMIT';
      throw overrun();
    }
    tally.toolCalls++;
    return {signal:lifetime, guard:check};
  }

  function failure(reason, signal) {
    if (signal?.aborted || reason?.name === 'AbortError') throw reason;
    const error = publicError(reason);
    tally.error ??= error.code;
    if (error.code === 'memory/conflict' || error.code === 'skill/conflict') add(tally.applied, 'conflicts');
    return error;
  }

  function register(definition) {
    agentCtx.tools.register({...definition, async execute(args, exec) {
      const options = admit(exec);
      try { return await definition.execute(args, options); }
      catch (error) {
        if (!options.signal?.aborted && error?.name !== 'AbortError') {
          tally.error ??= error?.code === 'INVALID_ARGS' ? 'INVALID_ARGS' : 'REVIEW_FAILED';
        }
        throw error;
      }
    }});
  }

  register(memoryToolDefinition({store,getConfig,targets:TARGETS,defineTool,mutationOptions:options=>options,reportCode:true,
    async mutate(target, operations, options) {
      try {
        const snapshot = revisions.get(target);
        if (snapshot?.error) throw snapshot.error;
        const result = await mutate(target, operations, {...options, source:'review', sessionId, expectedRevision:snapshot?.revision});
        if (result.staged) add(tally.staged, 'memoryBatches');
        else if (result.changed) {
          snapshot.revision = hash(result.batch.text);
          add(tally.applied, 'memoryAdded', result.batch.added);
        }
        return result;
      } catch (error) { throw failure(error, options.signal); }
    },
  }));

  if (!job.skillsEnabled) return;
  const reads = new Map();
  const proposals = new Map();
  let proposalCount = 0;
  let tail = Promise.resolve();
  const registerSkill = (action, description, parameters, execute) => register(defineTool({
    name:'skill_'+action, description, parameters:{name:string,...parameters},
    output:{schema:object({success:boolean,changed:boolean,staged:boolean,
      text:{type:'string'},hash:{type:'string'},locked:{type:'boolean'},code:{type:'string'},error:{type:'string'}}),
    render:(_args,result) => [{type:'text', text:!result.success ? `[${result.code}] ${result.error}`
      : result.text !== undefined ? `Hash: ${result.hash}${result.locked ? ' (locked)' : ''}\n\n${result.text}`
      : result.staged ? 'Skill proposal staged for owner approval; not saved.' : 'No skill change.'}]},
    async execute(args, options) {
      const check = () => {
        options.guard();
        if (getConfig().reviewSkillsEnabled !== true) throw new MemoryError('memory/review-disabled','Skill review is disabled.');
      };
      try {
        check();
        if (typeof args.name !== 'string' || args.name.length < 2 || args.name.length > 64 || !SKILL_NAME_PATTERN.test(args.name)) {
          throw new MemoryError('skill/invalid','Invalid skill name.');
        }
        const result = await execute(args, {...options, guard:check});
        return {success:true,changed:false,staged:false,...result};
      } catch (error) {
        const {code,message} = failure(error, options.signal);
        return {success:false,changed:false,staged:false,code,error:message};
      }
    },
  }));

  async function scope(action, name, options) {
    if (!skills?.catalog || !skills?.checkTarget) throw unavailable();
    const {cwd:originCwd} = await skills.catalog(sessionId, options.signal);
    options.guard();
    const target = {action,name,sessionId,originCwd,signal:options.signal};
    await skills.checkTarget(target);
    options.guard();
    return target;
  }

  registerSkill('read', 'Read the current SKILL.md and hash. Support files are not available.', {}, async ({name}, options) => {
    await scope('update', name, options);
    const current = skills.read(name);
    if (!current) throw conflict();
    reads.set(name, current.hash);
    return {text:current.text, hash:current.hash, locked:current.locked === true};
  });

  function propose(action, {name, content, files, expectedHash}, options) {
    const next = tail.then(async () => {
      options.guard();
      if (!pending?.stageSkill) throw unavailable();
      if (proposals.has(name) && proposals.get(name) !== action) throw conflict();
      const target = await scope(action, name, options);
      let before;
      if (action === 'update') {
        before = skills.read(name);
        if (!before || before.locked || reads.get(name) !== expectedHash || before.hash !== expectedHash) throw conflict();
        before = {text:before.text,hash:before.hash};
      }
      const authored = files === undefined ? {content} : {content,files};
      const staged = await pending.stageSkill({...target,authored,before,skipNoop:true,guard() {
        options.guard();
        if (proposalCount >= REVIEW_SKILL_PROPOSAL_LIMIT) throw reviewSkillProposalLimit();
      }});
      if (!staged) return {};
      proposals.set(name, action);
      proposalCount++;
      add(tally.staged, action === 'create' ? 'skillCreates' : 'skillUpdates');
      return {staged:true};
    });
    tail = next.catch(() => {});
    return next;
  }

  registerSkill('create', 'Propose a new skill for owner approval. Optional Markdown files belong under references/ or examples/.',
    {content:string, files:{type:'array',items:object({path:string,content:string})}}, (args,opts) => propose('create',args,opts));
  registerSkill('update', 'Propose replacement SKILL.md for owner approval. First read the skill and pass its hash.',
    {content:string, expectedHash:string}, (args,opts) => propose('update',args,opts));
}
