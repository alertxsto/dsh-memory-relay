import { TARGETS } from '../core/engine.js';
import { MemoryError, publicError } from '../core/errors.js';
import { strictJSON } from '../core/json.js';
import { hash } from '../core/store.js';

const PREFIX = '/api/dsh-memory/';
const MAX_BODY = 256 * 1024;
const MAX_DRAIN = 4 * 1024 * 1024;
const DRAIN_MS = 250;
const REVISION = /^[a-f0-9]{64}$/;
const sessionIdValid = id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(id);
const noStore = {'cache-control':'no-store','x-content-type-options':'nosniff'};
const fail = (code,message) => { throw new MemoryError(code,message); };
const invalid = () => fail('memory/invalid-request','Invalid request.');
const unavailable = () => fail('memory/unavailable','Memory is unavailable.');
const tooLarge = () => fail('memory/too-large','Request body exceeds the 256 KiB limit.');

const statusFor = {
  'memory/invalid-request':400, 'memory/invalid-config':400, 'memory/disabled':403, 'memory/review-disabled':403,
  'memory/pending-not-found':404, 'memory/conflict':409, 'skill/conflict':409, 'memory/no-eligible-turn':409,
  'memory/already-applied':409, 'memory/too-large':413, 'memory/overflow':422, 'memory/blocked':422,
  'memory/invalid-entry':422, 'memory/queue-full':429, 'memory/unavailable':503,
};
const json = (value,status=200) => Response.json(value,{status,headers:noStore});

// rc.5 answers before reading the request body; a client still uploading sees
// a socket reset instead of the 413. Drain the small remainder under a byte,
// time and cancellation budget before answering.
async function drainOversize(reader, excess) {
  if (excess >= MAX_DRAIN) return 'abandoned';
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => resolve('deadline'), DRAIN_MS);
    if (typeof timer.unref === 'function') timer.unref();
  });
  try {
    while (excess < MAX_DRAIN) {
      const pending = reader.read();
      const next = await Promise.race([pending, deadline]);
      if (next === 'deadline') return 'abandoned';
      if (next.done) return 'drained';
      excess += next.value?.byteLength ?? 0;
    }
  } catch { return 'drained'; }
  finally { clearTimeout(timer); }
  return 'drained';
}

export async function readJsonRequest(request) {
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(request.headers.get('content-type') ?? '')) invalid();
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_BODY) tooLarge();
  if (!request.body) invalid();
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let bytes = 0, text = '', release = true;
  try {
    for (;;) {
      request.signal.throwIfAborted();
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY) {
        if (await drainOversize(reader,bytes-MAX_BODY) === 'abandoned') release = false;
        throw tooLarge();
      }
      text += decoder.decode(value,{stream:true});
    }
    request.signal.throwIfAborted();
    text += decoder.decode();
    return strictJSON(text);
  } catch(error) {
    if (error instanceof MemoryError || request.signal.aborted) throw error;
    return invalid();
  } finally {
    if (release) { try { reader.releaseLock(); } catch { /* a read may still be settling */ } }
  }
}

function shape(value,required,optional=[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  if (!required.every(field=>Object.hasOwn(value,field)) || Object.keys(value).some(field=>!required.includes(field) && !optional.includes(field))) invalid();
  return value;
}

function query(request,keys) {
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) if (!keys.includes(key) || params.getAll(key).length !== 1) invalid();
  return params;
}

function wrap(handler) {
  return async request => {
    try { return await handler(request); }
    catch(error) {
      const safe = request.signal.aborted ? new MemoryError('memory/unavailable','Request canceled.') : publicError(error);
      return json({error:{code:safe.code,message:safe.message}},statusFor[safe.code] ?? 500);
    }
  };
}

export function memoryRouteDefinitions({store,pending,getConfig,notifications,review}) {
  const needStore = () => store ?? unavailable();
  const needPending = () => pending ?? unavailable();
  const reviewService = () => typeof review==='function' ? review() : review;
  const identity = store ? hash('dsh-memory:'+store.root) : null;
  return [
    ['state','GET',async request => {
      query(request,[]);
      const config = getConfig();
      const service = reviewService();
      let reviewState = { enabled:false, available:false, eligible:[], recent:[], active:false };
      if (service) { try { reviewState = await service.status(); } catch (error) { reviewState = { ...reviewState, error: String(error?.stack ?? error).slice(0, 300) }; } }
      return json({available:!!store,root:store?.root??null,identity,
        activation:{enabled:config.enabled,memoryEnabled:config.memoryEnabled,userEnabled:config.userEnabled,storageDir:config.storageDir},
        stores:store ? Object.fromEntries(TARGETS.map(target=>[target,store.readOwner(target)])) : {},
        pending:pending ? await pending.list() : [],
        review: reviewState,
        notify:config.reviewNotify});
    }],
    ['pending-detail','GET',async request => {
      const id = query(request,['id']).get('id');
      if (!id) invalid();
      return json(await needPending().detail(id));
    }],
    ['write','POST',async request => {
      query(request,[]);
      const {target,text,expectedRevision} = shape(await readJsonRequest(request),['target','text','expectedRevision']);
      if (!TARGETS.includes(target) || typeof text !== 'string' || typeof expectedRevision !== 'string' || !REVISION.test(expectedRevision)) invalid();
      const storage = needStore();
      await storage.commit(target,text,expectedRevision,{signal:request.signal});
      return json({store:storage.readOwner(target)});
    }],
    ['pending','POST',async request => {
      query(request,[]);
      const {action,id} = shape(await readJsonRequest(request),['action','id']);
      if ((action!=='approve' && action!=='reject') || typeof id!=='string') invalid();
      return json(await needPending().decide(id,action,request.signal));
    }],
    ['review','POST',async request => {
      query(request,[]);
      const value = shape(await readJsonRequest(request),[],['sessionId']);
      if (Object.hasOwn(value,'sessionId') && !sessionIdValid(value.sessionId)) invalid();
      const service = reviewService();
      if (!service) fail('memory/review-disabled','Review is disabled or unavailable.');
      await service.runNow(value.sessionId);
      return json({queued:true},202);
    }],
    ['last','GET',async request => {
      const raw = query(request,['since']).get('since');
      if (raw !== null && (!/^\d{1,16}$/.test(raw) || !Number.isSafeInteger(Number(raw)))) invalid();
      const {seq,event} = notifications ? await notifications.latest(raw === null ? null : Number(raw)) : {seq:0,event:null};
      return json({identity,mode:getConfig().reviewNotify,seq,event});
    }],
  ].map(([key,method,fetch])=>({path:PREFIX+key,methods:[method],requestBody:method==='GET'?'buffered':'streaming',fetch:wrap(fetch)}));
}

export function registerMemoryRoutes(ctx,services) {
  for(const route of memoryRouteDefinitions(services)) ctx.connection.fetch.register(route);
}