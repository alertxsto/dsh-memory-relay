import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import Schema from '@deepseek-ai/schemastery';
import { tool } from './tool.js';
export const inject = ['tools', 'systemPrompt', 'llm', 'agents', 'sessions', 'skills'];
export const Config = Schema.object({reviewEnabled:Schema.boolean().default(false).volatile(),reviewModel:Schema.string().default('').volatile()});
const provider = 'memory-m0-fixture', model = 'fixture';
class FixtureAdapter extends LlmAdapter {
  captures = [];
  async listModels() { return [{ provider, id: model, name: model }]; }
  async resolveModel() { return { provider, id: model, name: model, context: { contextWindow:32768 } }; }
  async *stream(options) {
    this.captures.push(options);
    yield {type:'block-start', index:0, blockType:'text'};
    yield {type:'text-delta', index:0, text:'M0 assistant fixture'};
    yield {type:'block-end', index:0, block:{type:'text',text:'M0 assistant fixture'}};
    yield {type:'finish', reason:{kind:'stop'}};
  }
}
export function apply(ctx, config) {
  const profile = ctx.get('profileContext');
  assert.equal(profile.home,process.env.DSH_HOME);
  assert.equal(profile.dir,join(profile.home,'profiles',profile.name));
  assert.deepEqual(tool.parameters.required,['target','operations']);
  assert.deepEqual(tool.parameters.properties.operations.items.required,['action']);
  assert.deepEqual(tool.output.schema.required,['success','changed','target','staged','usage','summary','entries','error']);
  ctx.tools.register(tool);
  ctx.systemPrompt.section({name:'memory:injected',order:400,interpolate:false,text: ({agent}) => agent ? 'M0 memory {{literal}}' : ''});
  const adapter = new FixtureAdapter();
  ctx.llm.registerAdapter([provider],adapter);
  const instance = randomUUID();
  const turns = new Map();
  ctx.on('session/event', (session,event) => {
    const turn = turns.get(session.id);
    if (!turn) return;
    assert.equal(ctx.sessions.get(session.id),session);
    assert.equal(ctx.agents.get(session.id)?.session,session);
    assert.ok(event.seq >= session.firstLiveSeq);
    turn.events.push(event.type);
    if(event.type==='turn/end') turn.resolve(event.data.reason.kind);
  });
  async function probeTurn() {
    const sessionId = randomUUID();
    const handle = await ctx.agents.create({sessionId,meta:{cwd:profile.cwd},agentOptions:{provider,model}});
    const events = [];
    const {promise,resolve} = Promise.withResolvers();
    turns.set(sessionId,{events,resolve});
    try {
      adapter.captures.length=0;
      handle.agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'M0 human fixture'}]}));
      const reason=await Promise.race([promise,new Promise(resolve=>setTimeout(resolve,8000,'timeout').unref())]);
      const request=adapter.captures.find(r=>r.messages?.some(m=>m.content?.some(b=>b.text==='M0 human fixture')));
      const prompt=request?.messages?.filter(m=>m.role==='system').flatMap(m=>m.content).map(b=>b.text).join('')??request?.system??'';
      return { reason, events, captured:!!request, promptMarker:prompt.includes('M0 memory {{literal}}'), toolVisible:!!request?.tools?.some(t=>t.name==='memory') };
    } finally {turns.delete(sessionId); await handle.dispose();}
  }
  ctx.inject(['connection'], (scope) => {
    const path = '/api/dsh-memory/m0';
    const connection=scope.get('connection');
    let calls = 0;
    connection.fetch.register({path:path+'/mutation',methods:['POST'],requestBody:'streaming',async fetch(req) {
      await req.text();
      calls++; return Response.json({calls,...await probeTurn()});
    }});
    connection.fetch.register({path,methods:['GET'],requestBody:'buffered',async fetch() {
      const value=await tool.execute({target:'memory',operations:[]},{});
      const skillRoot=join(profile.home,'skills');
      const skill=(await ctx.skills.list({cwd:profile.cwd})).find(s=>s.name==='memory-m0-probe');
      return Response.json({calls,root:join(profile.dir,'memories'),skillRoot,skillDiscovered:skill?.source==='user-dsh' && skill.path===join(skillRoot,'memory-m0-probe','SKILL.md'),reviewEnabled:config.reviewEnabled.get(),reviewModel:config.reviewModel.get(),instance,value});
    }});
    const dispatcher=connection.createSharedFetchHandler('/api');
    connection.fetch.register({path:path+'/teardown',methods:['POST'],requestBody:'streaming',async fetch(req) {
      await req.text();
      const root=ctx.root;
      setTimeout(async()=>{
        try {
          await ctx.fiber.dispose();
          assert.equal(root.tools.get('memory'),undefined);
          assert.ok(!(await root.systemPrompt.assemble()).sections.some(s=>s.name==='memory:injected'));
          console.log('M0 teardown: tool and prompt gone');
        } catch(error) { console.error(error);process.exitCode=1; }
      },20);
      return Response.json({disposing:true});
    }});
    // Feed only a synthetic in-process non-owner to the real dispatcher.
    void (async () => {
      const peer=connection.createPeer({principal:{kind:'m0-non-owner'},interactions:'none'});
      for (const method of ['GET','POST']) {
        const response=await dispatcher.fetch(new Request('http://127.0.0.1'+path+(method==='POST'?'/mutation':''),{method}),peer);
        assert.equal(response.status,403);
      }
      await peer.dispose();
      assert.equal(calls,0);
      console.log('M0 shared dispatcher: non-owner GET/POST=403; handler untouched');
    })().catch(error => { console.error(error);process.exitCode=1; });
  }, 'M0 connection');
  ctx.effect(() => () => console.log('M0 fixture disposed'), 'M0 teardown');
}
