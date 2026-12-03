import { applyOperations } from '../core/engine.js';
import { MemoryError } from '../core/errors.js';

const conflict = () => new MemoryError('memory/conflict','Memory changed. Refresh and retry against the current entries.');
const unavailable = () => new MemoryError('memory/unavailable','The memory approval queue is unavailable. Nothing was saved.');

export function changeSummary(batch) {
  return [batch.added && 'Added '+batch.added+(batch.added===1?' entry':' entries'),
    batch.patched && 'patched '+batch.patched, batch.removed && 'removed '+batch.removed].filter(Boolean).join('; ')+'.';
}

/** Shared write policy for foreground tools and separately consented review. */
export function createMemoryMutation({store,getConfig,stage}) {
  return async (target,operations,{source='tool',expectedRevision,sessionId,signal,guard=()=>{}}={}) => {
    signal?.throwIfAborted();
    guard();
    const before = store.read(target);
    if (expectedRevision !== undefined && before.revision !== expectedRevision) throw conflict();
    const config = getConfig();
    const reviewCorrection = source === 'review' && Array.isArray(operations) && operations.some(op => op?.action === 'patch' || op?.action === 'remove');
    const mustStage = config.writeApproval || reviewCorrection;
    const batch = applyOperations(before,operations,{scan:config.securityScan});
    if (!batch.ok) throw batch.error;
    if (!batch.changed) return {staged:false,changed:false,batch,summary:batch.duplicates?'No duplicate entries added.':'No memory change.'};
    const summary = changeSummary(batch);
    const check = () => {
      signal?.throwIfAborted();
      guard();
      if (!mustStage && getConfig().writeApproval) throw conflict();
    };
    if (mustStage) {
      if (!stage) throw unavailable();
      await stage({target,before,batch,source,sessionId,summary,signal,guard:check});
      return {staged:true,changed:false,batch,summary:'Staged for approval; not saved.'};
    }
    await store.commit(target,batch.text,before.revision,{signal,beforePublish:check});
    return {staged:false,changed:true,batch,summary};
  };
}
