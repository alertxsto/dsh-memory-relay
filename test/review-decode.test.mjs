import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAnalysis, sanitizeCatalog, buildAnalysisPayload } from '../lib/host/review/analyze.js';
import { parseAuthored, buildAuthorPayload } from '../lib/host/review/author.js';
import { redactText } from '../lib/host/review/redact.js';

const op = (o) => JSON.stringify(o);

test('analysis accepts only the documented shapes and bounds', () => {
  const ok = parseAnalysis(JSON.stringify({
    memory: [{ target:'memory', action:'add', content:'Synthetic fact.' },
      { target:'user', action:'patch', old_text:'concise', content:'brief' }],
    skill_candidates: [{ action:'create', name:'example-flow', description:'A verified flow.', goal:'Record the flow.' }],
    summary: 'one entry',
  }));
  assert.equal(ok.memory.length, 2);
  assert.equal(ok.skill_candidates[0].name, 'example-flow');
  for (const bad of [
    '{"memory":[],"skill_candidates":[]}',
    op({ memory:[], skill_candidates:[], summary:'x', extra:1 }),
    op({ memory:[{ target:'system', action:'add', content:'x' }], skill_candidates:[], summary:'x' }),
    op({ memory:[{ target:'memory', action:'add', content:'x', note:'y' }], skill_candidates:[], summary:'x' }),
    op({ memory:[{ target:'memory', action:'add', content:'' }], skill_candidates:[], summary:'x' }),
    op({ memory:[], skill_candidates:[{ action:'delete', name:'a-b', goal:'x' }], summary:'x' }),
    op({ memory:[], skill_candidates:[], summary:'x'.repeat(201) }),
    op({ memory:Array(13).fill({ target:'memory', action:'add', content:'x' }), skill_candidates:[], summary:'x' }),
    op({ memory:[], skill_candidates:Array(3).fill({ action:'update', name:'a-b', goal:'g' }), summary:'x' }),
    '```json\n{"memory":[],"skill_candidates":[],"summary":""}\n```',
  ]) assert.throws(() => parseAnalysis(bad), { code: 'memory/invalid-request' }, bad);
});

test('analysis payload carries entries but no revisions, and redacts secrets', () => {
  const { payload, excluded } = buildAnalysisPayload({
    stores: { memory:{ enabled:true, usage:{chars:10,limit:3200,percent:0}, entries:['secret sk-abcdefghijklmnopqrstuvwx here'] } },
    limits: { remaining:{memory:3190,user:2000}, staged:['patch','remove','writeApproval'] },
    catalog: [],
    digest: 'user: call me with token ghp_abcdefghijklmnopqrstuvwxyz012345',
  });
  assert.ok(!payload.includes('revision'));
  assert.deepEqual(excluded, ['memory']);
  assert.ok(!payload.includes('sk-abcdefghijklmnopqrstuvwx'));
  assert.ok(!payload.includes('ghp_abcdefghijklmnopqrstuvwxyz012345'));
  assert.match(payload, /<conversation_digest>/);
  assert.doesNotMatch(payload, /<skill_catalog>/);
});

test('catalog sanitization is bounded and drops invalid names', () => {
  const rows = sanitizeCatalog([{name:'good-skill',description:'d'},{name:'Bad Name',description:'d'},{name:'another-skill',description:'x'.repeat(5000)}]);
  assert.deepEqual(rows.map(r=>r.name), ['good-skill','another-skill']);
  assert.ok(rows[1].description.length <= 1024);
});

test('authored skill shapes: update cannot carry files; create paths are constrained', () => {
  assert.deepEqual(parseAuthored('{"content":"# x"}','update'), { content:'# x' });
  assert.throws(() => parseAuthored('{"content":"# x","files":[]}','update'), { code:'skill/invalid' });
  assert.deepEqual(parseAuthored('{"content":"# x"}','create'), { content:'# x' });
  const created = parseAuthored(JSON.stringify({ content:'# x', files:[{path:'references/a.md',content:'# a'},{path:'examples/deep/b.md',content:'# b'}] }),'create');
  assert.equal(created.files.length, 2);
  for (const path of ['../escape.md','references/../a.md','scripts/a.md','references/a.txt','/abs/a.md','references//a.md']) {
    assert.throws(() => parseAuthored(JSON.stringify({content:'# x',files:[{path,content:'# a'}]}),'create'), { code:'skill/invalid' }, path);
  }
  assert.throws(() => parseAuthored(JSON.stringify({content:'# x',files:[{path:'references/a.md',content:'# a'},{path:'references/a.md',content:'# b'}]}),'create'), { code:'skill/invalid' });
});

test('author payload bounds the current document and redacts evidence', () => {
  const payload = buildAuthorPayload({ action:'update', name:'example-flow', goal:'Fix the token sk-ant-abcdefghijklmnopqrstuv',
    current:'---\nname: example-flow\n---\nbody', catalog:[{name:'example-flow',description:'d'}], digest:'d'.repeat(20000) });
  assert.match(payload, /<current_skill_md>/);
  assert.ok(payload.includes('name: example-flow'));
  assert.ok(!payload.includes('sk-ant-abcdefghijklmnopqrstuv'));
  assert.ok(payload.length < 20000);
});

test('author refuses a current skill that would need redaction or truncation', () => {
  for (const current of ['# Fixture\npassword: "not-a-real-password"\n', '界'.repeat(6000)]) {
    assert.throws(() => buildAuthorPayload({ action: 'update', name: 'example-flow', current }), { code: 'skill/invalid' });
  }
});

test('redaction keeps ordinary multilingual prose intact', () => {
  const prose = 'Préférence : réponses concises et contoh teknis bahasa Indonesia.';
  assert.equal(redactText(prose), prose);
  assert.match(redactText('Authorization: Bearer abc.def.ghi'), /\[redacted/);
});
