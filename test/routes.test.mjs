import test from 'node:test';
import assert from 'node:assert/strict';
import { strictJSON } from '../lib/core/json.js';
import { MemoryError } from '../lib/core/errors.js';
import { memoryRouteDefinitions } from '../lib/host/routes.js';
import { defaults } from '../lib/config.js';

const revision='0'.repeat(64);
const prefix='http://dsh.internal/api/dsh-memory/';
const contentType={'content-type':'application/json'};
function api(overrides={}) {
  const effects=[];
  const store={root:'/synthetic/profile/memories',readOwner:target=>({target,revision}),
    async commit(target,text,expected){effects.push({target,text,expected});}};
  const pending={async list(){return [];},async detail(id){return {id};},async decide(id,action){effects.push({id,action});return {id,action};}};
  const defs=memoryRouteDefinitions({store,pending,getConfig:()=>defaults,...overrides});
  return {effects,defs,call(path,init) {
    const request=new Request(prefix+path,init);
    const route=defs.find(d=>d.path===new URL(request.url).pathname && d.methods.includes(request.method));
    return route.fetch(request);
  }};
}
const raw = body=>({method:'POST',headers:contentType,body});
const post = value=>raw(JSON.stringify(value));

async function code(response,status,value) {
  assert.equal(response.status,status);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const data=await response.json();
  assert.equal(data.error?.code,value);
  return data;
}

test('strict JSON rejects duplicate keys after unescaping, depth, malformed UTF-8 framing and overflow numbers',()=>{
  assert.equal(Object.getPrototypeOf(strictJSON('{"__proto__":{"hello":true}}')),null);
  assert.deepEqual(JSON.parse(JSON.stringify(strictJSON(' [{"string":"🙂","int":12.5,"boolean":true,"missing":null}] '))),
    [{string:'🙂',int:12.5,boolean:true,missing:null}]);
  for(const bad of ['{"key":1,"k\\u0065y":2}','{"key":1,}','[1,]','1e999','true false','"\\ud800"','[01]',
    '['.repeat(34)+']'.repeat(34),'\uFEFF{}']) assert.throws(()=>strictJSON(bad),SyntaxError,bad);
});

test('owner route shapes, no-store and body modes',async()=>{
  const {call,defs,effects}=api();
  assert.equal(new Set(defs.map(d=>d.path)).size,defs.length);
  assert.ok(defs.every(d=>d.requestBody===(d.methods[0]==='GET'?'buffered':'streaming')));
  const state=await call('state');
  assert.equal((await code(state,200)).activation.enabled,true);
  const data=await code(await call('write',post({target:'user',text:'synthetic 偏好',expectedRevision:revision})),200);
  assert.equal(data.store.target,'user');
  assert.deepEqual(effects,[{target:'user',text:'synthetic 偏好',expected:revision}]);
  await code(await call('pending-detail?id=one&id=two'),400,'memory/invalid-request');
  await code(await call('last?since=-1'),400,'memory/invalid-request');
  await code(await call('state?junk=true'),400,'memory/invalid-request');
});

test('invalid type, fields, repeated keys, encoding, and actual streamed bytes have no side effects',async()=>{
  const {call,effects}=api();
  for (const payload of [post({target:'memory',text:'abc'}),post({target:'bad',text:'abc',expectedRevision:revision}),
    post({target:'memory',text:'abc',expectedRevision:revision,force:true}),post({target:'memory',text:['abc'],expectedRevision:revision}),
    raw('{"target":"memory","target":"user"}'),raw(new Uint8Array([0x22,0xc0,0xaf,0x22])),
    {method:'POST',body:'{}',headers:{'content-type':'text/plain'}}]) await code(await call('write',payload),400,'memory/invalid-request');
  let chunks=0;
  const stream=new ReadableStream({pull(controller){
    if(chunks++<5) controller.enqueue(new Uint8Array(64*1024).fill(0x20));
    else controller.close();
  }});
  await code(await call('write',{method:'POST',headers:contentType,body:stream,duplex:'half'}),413,'memory/too-large');
  assert.equal(effects.length,0);
});

test('review accepts only eligible session selections and maps errors safely',async()=>{
  const off=api();
  await code(await off.call('review',post({prompt:'must never be accepted'})),400,'memory/invalid-request');
  await code(await off.call('review',post({})),403,'memory/review-disabled');
  const known=api({review:{async runNow(id) {
    if(!id) throw new MemoryError('memory/no-eligible-turn','No eligible turn.');
    if(id==='full') throw new MemoryError('memory/queue-full','Queue full.');
    if(id==='throw') throw new Error('/private/file secret raw details');
  }}});
  await code(await known.call('review',post({})),409,'memory/no-eligible-turn');
  await code(await known.call('review',post({sessionId:'full'})),429,'memory/queue-full');
  assert.deepEqual(await code(await known.call('review',post({sessionId:'ready'})),202),{queued:true});
  const failure=await code(await known.call('review',post({sessionId:'throw'})),500,'memory/io');
  assert.doesNotMatch(JSON.stringify(failure),/secret|private/);
});
