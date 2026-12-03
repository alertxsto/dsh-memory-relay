import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, defaults, readConfig, targetPolicy } from '../lib/config.js';

const decode = value => Config['~standard'].validate(value);

test('off by default; only live policy fields decode as volatile', () => {
  const result = decode({});
  assert.equal(result.issues, undefined);
  assert.equal(typeof result.value.reviewEnabled.get, 'function');
  assert.equal(result.value.userEnabled, true);
  assert.deepEqual(readConfig(result.value), defaults);
  assert.deepEqual(targetPolicy(result.value,'memory'),{enabled:true,limit:3200,scan:true});
});

test('consent requires both explicit route fields and rejects inconsistent budgets', () => {
  for (const value of [
    {reviewEnabled:true},
    {reviewEnabled:true,reviewProvider:'fake'},
    {reviewEnabled:true,reviewProvider:'fake',reviewModel:' fixture'},
    {reviewEnabled:true,reviewProvider:'fake',reviewModel:String.fromCharCode(0xd800)},
    {reviewMaxTranscriptChars:2000,reviewMinChars:2001},
    {reviewExcludedSessionIds:Array(201).fill('fixture')},
    {maxPending:1.5},
  ]) assert.ok(decode(value).issues?.length, JSON.stringify(value));
  const accepted = decode({reviewProvider:'fake',reviewModel:'test',reviewEnabled:true});
  assert.equal(readConfig(accepted.value).reviewEnabled, true);
});

test('store policy is explicitly per target and obeys activation flags', () => {
  assert.deepEqual(targetPolicy({enabled:false},'user'),{enabled:false,limit:2000,scan:true});
  assert.deepEqual(targetPolicy({memoryEnabled:false,securityScan:false},'memory'),{enabled:false,limit:3200,scan:false});
  assert.throws(()=>targetPolicy({},'../user'),{code:'memory/invalid-request'});
});
