import { TARGETS, usageFor } from '../core/engine.js';
import { MemoryError, publicError } from '../core/errors.js';

export const REVIEW_SKILL_PROPOSAL_LIMIT = 2;
/** Shared with the safe scoped tools so both review paths refuse the third proposal identically. */
export const reviewSkillProposalLimit = () =>
  new MemoryError('skill/proposal-limit', 'Review may stage at most two skill proposals.');

const required = type => ({type,required:true});
const target = {...required('string'),enum:[...TARGETS]};
const strings = {type:'array',items:{type:'string'}};
const object = properties => ({type:'object',additionalProperties:false,properties});
const usage = {...object({chars:required('integer'),limit:required('integer'),percent:required('integer')}),required:true};
const number = new Intl.NumberFormat('en-US');
const DESCRIPTION = "Manage your persistent memory, which survives across sessions. It has two stores: \"memory\" (your own notes about this environment, project conventions, tool behavior, completed work, and lessons learned) and \"user\" (the user's profile: name, role, preferences, communication style, expectations).\n\nCall this tool to save a durable, non-sensitive fact or correct a stale entry. System prompt memory is frozen after first assembly for this live agent. A committed write affects later live agents; a staged result is a proposal awaiting owner approval and must not be reported as saved.\n\nOperations are applied as one atomic batch. Use \"add\" for a new entry, \"patch\" to replace a unique substring inside one entry while keeping the rest, and \"remove\" to delete the entry containing a unique substring. Keep entries compact and information-dense; merge related facts instead of adding one fact per entry. Both stores are strictly bounded: when a write would exceed the store's character limit, the call fails and reports how many characters must be freed; retry with one batch that removes or shortens stale entries and adds the new one.";

function description(targets) {
  if (targets.length === 2) return DESCRIPTION;
  const first = targets[0] === 'memory' ? 'Manage your persistent agent notes in the "memory" store (the only enabled target).' : 'Manage the persistent user profile in the "user" store (the only enabled target).';
  return DESCRIPTION.replace(/^[^\n]*/,first).replace('Both stores are strictly bounded','The enabled store is strictly bounded');
}

export function renderMemoryToolResult(value) {
  const usageText = TARGETS.map(name => {
    const {percent,chars,limit} = value.usage[name];
    return name+' '+percent+'% ('+number.format(chars)+'/'+number.format(limit)+')';
  }).join(', ');
  const status = !value.success ? 'Memory update failed: '+(value.code ? '['+value.code+'] ' : '')+value.error
    : value.staged ? 'Memory change proposed for approval; not saved.'
    : value.changed ? 'Memory updated ('+value.target+' store).'
    : value.summary;
  const text = [status+' Usage: '+usageText+'.'];
  if (value.entries.length) text.push('Current '+value.target+' entries:',...value.entries.map((entry,i)=>(i+1)+'. '+entry));
  if (value.closest_entries?.length) text.push('Possible matches:', ...value.closest_entries.map(entry=>'- '+entry));
  const rendered = text.join('\n');
  const marker = '\n[… truncated]';
  return rendered.length > 7000 ? rendered.slice(0,7000-marker.length).toWellFormed()+marker : rendered;
}

/**
 * Child review session -> parent job provenance for the global tools. Warm
 * review executes the inherited `memory`/`skill_manage` definitions, so the
 * host has to attribute their writes to the parent session and to the review
 * source. Mappings are job-scoped: a claim belongs to one run and is released
 * when that run disposes, so a later session with a recycled id starts clean.
 */
export function createReviewSources() {
  const parents = new Map();
  const tallies = new Map();
  const bump = (counts, key, amount) => { if (counts && amount > 0) counts[key] = (counts[key] ?? 0) + amount; };
  return {
    claim(childId, parentId, tally) {
      if (typeof childId !== 'string' || typeof parentId !== 'string' || !childId || !parentId) return false;
      parents.set(childId, parentId);
      if (tally) tallies.set(parentId, tally);
      return true;
    },
    release(childId) {
      const parentId = parents.get(childId);
      parents.delete(childId);
      if (parentId !== undefined) tallies.delete(parentId);
    },
    parentOf(sessionId) { return parents.get(sessionId); },
    /** Provenance for one global-tool execution, keyed by the calling session. */
    provenance(exec) {
      const sessionId = exec.agent?.session?.id;
      const parentId = parents.get(sessionId);
      return parentId === undefined ? {sessionId} : {sessionId:parentId, source:'review'};
    },
    observeMemory(sessionId, result) {
      const tally = tallies.get(sessionId);
      if (!tally || !result) return;
      if (result.staged) bump(tally.staged, 'memoryBatches', 1);
      else if (result.changed) bump(tally.applied, 'memoryAdded', result.batch?.added ?? 1);
    },
    observeSkill(sessionId, action, staged) {
      const tally = tallies.get(sessionId);
      if (!tally || !staged) return;
      bump(tally.staged, action === 'create' ? 'skillCreates' : 'skillUpdates', 1);
    },
    /**
     * First stable failure code from a review-attributed global tool. Safe-mode
     * review records the same code from its scoped tools, so the settled status
     * must not depend on which review surface executed the write.
     */
    observeFailure(sessionId, code) {
      if (typeof code !== 'string') return;
      const tally = tallies.get(sessionId);
      if (!tally) return;
      tally.error ??= code;
    },
    /** Successful review create/update proposals for one claimed parent job. */
    skillProposalCount(sessionId) {
      const tally = tallies.get(sessionId);
      if (!tally) return 0;
      const count = (tally.staged.skillCreates ?? 0) + (tally.staged.skillUpdates ?? 0);
      return Number.isSafeInteger(count) && count > 0 ? count : 0;
    },
  };
}

/** Only committed, validated views are exposed; draft and rejected text stay out of tool results. */
export function memoryToolDefinition({store,getConfig,mutate,targets,defineTool,mutationOptions,provenance,reportCode=false}) {
  return defineTool({
    name:'memory', description:description(targets),
    parameters:{target:{...target,description:'Store to update: agent notes or user profile.'},operations:{...required('array'),
      description:'Ordered atomic batch, at most 20. Later operations see earlier ones.',
      items:object({action:{...required('string'),description:'"add", "patch", or "remove".'},
        content:{type:'string',description:'New entry or replacement span.'},old_text:{type:'string',description:'Unique identifying substring.'}})}},
    output:{schema:object({success:required('boolean'),changed:required('boolean'),target,staged:required('boolean'),
      usage:{...object({memory:usage,user:usage}),required:true},summary:required('string'),entries:{...strings,required:true},error:required('string'),
      ...(reportCode ? {code:{type:'string'}} : {}),
      current_entries:strings,closest_entries:strings,overflow_chars:{type:'integer'},duplicates:{type:'integer'}}),
      render:(_args,value)=>[{type:'text',text:renderMemoryToolResult(value)}]},
    presentCall:args=>({card:'generic',title:'Memory '+args.target,kind:'edit'}),
    async execute(args,exec) {
      const options = mutationOptions ? mutationOptions(exec)
        : {signal:exec.signal,...(provenance ? provenance(exec) : {sessionId:exec.agent?.session?.id})};
      let result;
      let error;
      try { result = await mutate(args.target,args.operations,options); }
      catch (reason) {
        if (options.signal?.aborted || reason?.name==='AbortError') throw reason;
        error = publicError(reason);
      }
      const config = getConfig();
      const snapshots = {};
      const currentUsage = {};
      for (const name of TARGETS) {
        try { snapshots[name] = store.read(name); } catch { /* Fail closed. */ }
        currentUsage[name] = snapshots[name]?.usage ?? usageFor('',config[name+'CharLimit']);
      }
      const view = snapshots[args.target];
      const entries = view?.entries ?? [];
      const details = error?.details ?? {};
      const closest = view && details.closest_entries?.filter(entry=>entries.includes(entry));
      return {success:!error,changed:result?.changed??false,target:args.target,staged:result?.staged??false,
        usage:currentUsage,summary:result?.summary??'',entries,error:error?.message??'',
        ...(reportCode && error ? {code:error.code} : {}),
        ...(error && view ? {current_entries:entries} : {}), ...(closest?.length ? {closest_entries:closest} : {}),
        ...(Number.isInteger(details.overflow_chars) ? {overflow_chars:details.overflow_chars} : {}),
        ...(result?.batch.duplicates ? {duplicates:result.batch.duplicates} : {})};
    },
  });
}
