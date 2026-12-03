import { defineTool } from '@deepseek-ai/dsh-tools';
import { TARGETS, usageFor } from '../core/engine.js';
import { publicError } from '../core/errors.js';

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
  const status = !value.success ? 'Memory update failed: '+value.error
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

/** Only committed, validated views are exposed; draft and rejected text stay out of tool results. */
export function memoryToolDefinition({store,getConfig,mutate,targets}) {
  return defineTool({
    name:'memory', description:description(targets),
    parameters:{target:{...target,description:'Store to update: agent notes or user profile.'},operations:{...required('array'),
      description:'Ordered atomic batch, at most 20. Later operations see earlier ones.',
      items:object({action:{...required('string'),description:'"add", "patch", or "remove".'},
        content:{type:'string',description:'New entry or replacement span.'},old_text:{type:'string',description:'Unique identifying substring.'}})}},
    output:{schema:object({success:required('boolean'),changed:required('boolean'),target,staged:required('boolean'),
      usage:{...object({memory:usage,user:usage}),required:true},summary:required('string'),entries:{...strings,required:true},error:required('string'),
      current_entries:strings,closest_entries:strings,overflow_chars:{type:'integer'},duplicates:{type:'integer'}}),
      render:(_args,value)=>[{type:'text',text:renderMemoryToolResult(value)}]},
    presentCall:args=>({card:'generic',title:'Memory '+args.target,kind:'edit'}),
    async execute(args,exec) {
      let result;
      let error;
      try { result = await mutate(args.target,args.operations,{signal:exec.signal,sessionId:exec.agent?.session?.id}); }
      catch (reason) {
        if (exec.signal?.aborted || reason?.name==='AbortError') throw reason;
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
        ...(error && view ? {current_entries:entries} : {}), ...(closest?.length ? {closest_entries:closest} : {}),
        ...(Number.isInteger(details.overflow_chars) ? {overflow_chars:details.overflow_chars} : {}),
        ...(result?.batch.duplicates ? {duplicates:result.batch.duplicates} : {})};
    },
  });
}
