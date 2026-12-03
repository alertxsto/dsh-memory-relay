import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { redact, withScratchWeb } from './m2/launch.mjs';

const endpoint = '/api/dsh-memory/';
async function check({request,http,memoryRoot}) {
  const file=join(memoryRoot,'MEMORY.md');
  const call=(route,options,access)=>http(endpoint+route,options,access);
  const send=(route,data,access)=>call(route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)},access);
  const result=async(response,status,code) => {
    assert.equal(response.status,status,'unexpected owner response');
    assert.equal(response.headers.get('cache-control'),'no-store');
    const json=await response.json();
    if(code) assert.equal(json.error?.code,code);
    return json;
  };
  const get=async route=>result(await call(route),200);
  const memory=async()=> (await get('state')).stores.memory;
  const edit=(text,expectedRevision)=>send('write',{target:'memory',text,expectedRevision});
  const decide=(id,action)=>send('pending',{id,action});
  async function staged(content,ok=true) {
    const done=await request({operation:'turn',alias:'primary',marker:'M2 staging example',args:{target:'memory',operations:[{action:'add',content}]}});
    assert.equal(done.reason,'completed');
    assert.equal(done.outcomes.length,1);
    const value=done.outcomes[0].value;
    assert.equal(value.success,ok);
    assert.equal(value.changed,false);
    assert.equal(value.staged,ok);
    if(ok) {
      assert.equal(value.summary,'Staged for approval; not saved.');
      assert.match(done.outcomes[0].content[0].text,/proposed for approval; not saved/);
      assert.ok(!value.entries.includes(content));
    } else assert.match(value.error,/queue/i);
  }
  const initial=await memory();
  assert.equal(initial.text,'');
  assert.equal((await call('state',{}, {anonymous:true})).status,401);
  const guestWrite={target:'memory',text:'Non-owner must not write.',expectedRevision:initial.revision};
  assert.equal((await send('write',guestWrite,{anonymous:true})).status,401);
  assert.deepEqual(await request({operation:'guest-check',write:guestWrite}),{read:403,write:403});
  assert.equal((await call('write',{method:'PUT',body:'{}'})).status,404);
  assert.equal((await memory()).revision,initial.revision);
  console.log('A14 carrier: guest read and attempted mutation denied by the real shared dispatcher; anonymous 401; owner exact route available.');

  await result(await call('write',{method:'POST',headers:{'content-type':'application/json'},body:'{"text":"a","te\\u0078t":"b"}'}),400,'memory/invalid-request');
  const bytes=new ReadableStream({start(controller){
    for(let i=0;i<5;i++) controller.enqueue(new Uint8Array(64*1024).fill(0x20));
    controller.close();
  }});
  await result(await call('write',{method:'POST',headers:{'content-type':'application/json'},body:bytes,duplex:'half'}),413,'memory/too-large');
  assert.equal((await memory()).revision,initial.revision);

  // An explicit owner save repairs duplicates and bypasses the staging gate.
  await writeFile(file,'Synthetic duplicated fact.\n§\nSynthetic duplicated fact.\n',{mode:0o600});
  const repaired=await result(await edit('Synthetic duplicated fact.\n',(await memory()).revision),200);
  const ordinary='Synthetic duplicated fact.\n';
  assert.equal(repaired.store.text,ordinary);
  assert.equal((await get('state')).pending.length,0);
  assert.equal(await readFile(file,'utf8'),ordinary);
  await request({operation:'create',alias:'primary'});

  await staged('Owner can approve the new synthetic fact.');
  const [first]=(await get('state')).pending;
  assert.ok(first.id);
  assert.ok(!Object.hasOwn(first,'before') && !Object.hasOwn(first,'after'));
  const diff=await get('pending-detail?id='+first.id);
  assert.equal(diff.before.text,ordinary);
  assert.equal(diff.after.text,ordinary+'§\nOwner can approve the new synthetic fact.\n');
  assert.equal(await readFile(file,'utf8'),ordinary);
  const approved=await result(await decide(first.id,'approve'),200);
  assert.equal(approved.applied,true);
  assert.equal(await readFile(file,'utf8'),diff.after.text);
  await result(await decide(first.id,'approve'),404,'memory/pending-not-found');

  await staged('Old proposal should conflict after a newer edit.');
  const [stale]=(await get('state')).pending;
  const old=(await memory()).revision;
  await result(await edit('Newer synthetic owner edit.',old),200);
  await result(await edit('Stale direct edit.',old),409,'memory/conflict');
  await result(await decide(stale.id,'approve'),409,'memory/conflict');
  assert.equal((await get('pending-detail?id='+stale.id)).state,'conflict');
  assert.equal(await readFile(file,'utf8'),'Newer synthetic owner edit.\n');
  await result(await decide(stale.id,'reject'),200);

  await staged('Pending fixture one.');
  await staged('Pending fixture two.');
  await staged('Pending fixture three does not spill over.',false);
  const two=(await get('state')).pending;
  assert.equal(two.length,2);
  assert.equal(await readFile(file,'utf8'),'Newer synthetic owner edit.\n');
  for(const row of two) await result(await decide(row.id,'reject'),200);
  await result(await send('review',{}),403,'memory/review-disabled');
  console.log('A8/A13 carrier: real native tool staging, exact owner diff, explicit approval/rejection, duplicate and stale fencing, queue cap, duplicate repair, and streamed 413.');
}

try { await withScratchWeb(check,{memoryConfig:{writeApproval:true,maxPending:2}}); }
catch (error) { console.error(redact(error.stack??String(error))); process.exitCode=1; }
