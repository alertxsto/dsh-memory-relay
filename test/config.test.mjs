import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, defaults, readConfig, targetPolicy } from '../lib/config.js';
import * as configModule from '../lib/config.js';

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

test('session route does not require a fixed model and supports bounded review budgets', () => {
  const accepted = decode({reviewEnabled:true,reviewRoute:'session',reviewMemoryNudgeTurns:0,reviewSkillNudgeTurns:10,
    reviewMaxToolCalls:8,reviewMaxSteps:12,reviewMaxSeedBytes:262144});
  assert.equal(accepted.issues, undefined);
  assert.equal(readConfig(accepted.value).reviewRoute, 'session');
  for (const value of [{reviewRoute:'other'}, {reviewMemoryNudgeTurns:-1}, {reviewSkillNudgeTurns:1.5},
    {reviewMaxToolCalls:0}, {reviewMaxSteps:0}, {reviewMaxSeedBytes:0}]) {
    assert.ok(decode(value).issues?.length, JSON.stringify(value));
  }
});

test('review cache mode defaults to safe and keeps legacy v1 consent valid', () => {
  assert.equal(readConfig(decode({}).value).reviewCache, 'safe');
  const legacy = decode({reviewEnabled:true,reviewRoute:'session',reviewRouteChosen:true,
    reviewConsentVersion:'full-transcript-v1'});
  assert.equal(legacy.issues, undefined);
  const config = readConfig(legacy.value);
  assert.equal(config.reviewCache, 'safe');
  assert.equal(configModule.reviewAdmitted(config), true);
});

test('warm cache requires the session route and the warm transcript consent', () => {
  const warmConsent = configModule.consentVersionFor('warm');
  const warm = {reviewEnabled:true,reviewCache:'warm',reviewRoute:'session',reviewRouteChosen:true};
  for (const value of [
    {...warm,reviewConsentVersion:'full-transcript-v1'},
    {...warm,reviewRoute:'fixed',reviewProvider:'fake',reviewModel:'test',reviewConsentVersion:warmConsent},
    {...warm,reviewCache:'other',reviewConsentVersion:warmConsent},
  ]) assert.ok(decode(value).issues?.length, JSON.stringify(value));
  const accepted = decode({...warm,reviewConsentVersion:warmConsent});
  assert.equal(accepted.issues, undefined);
  const config = readConfig(accepted.value);
  assert.equal(config.reviewCache, 'warm');
  assert.equal(configModule.reviewAdmitted(config), true);
});

test('runtime config reads tolerate warm values that admission rejects', () => {
  const warm = {reviewEnabled:true,reviewCache:'warm',reviewRoute:'session',reviewRouteChosen:true};
  const cases = [
    {...warm,reviewConsentVersion:'full-transcript-v1'},
    {...warm,reviewConsentVersion:''},
    {...warm},
    {reviewEnabled:false,reviewCache:'warm',reviewRoute:'fixed'},
    {...warm,reviewRoute:'fixed',reviewProvider:'fake',reviewModel:'test',
      reviewConsentVersion:'full-transcript-warm-v1'},
  ];
  for (const value of cases) {
    let config;
    assert.doesNotThrow(() => { config = readConfig(value); }, JSON.stringify(value));
    assert.equal(config.reviewCache, 'warm');
    assert.equal(configModule.reviewAdmitted(config), false);
  }
});

test('the save boundary still rejects invalid warm settings', () => {
  const warmConsent = configModule.consentVersionFor('warm');
  for (const value of [
    {reviewEnabled:true,reviewCache:'warm',reviewRoute:'session',reviewRouteChosen:true,
      reviewConsentVersion:'full-transcript-v1'},
    {reviewEnabled:true,reviewCache:'warm',reviewRoute:'session',reviewRouteChosen:true},
    {reviewEnabled:false,reviewCache:'warm',reviewRoute:'fixed'},
    {reviewEnabled:true,reviewCache:'warm',reviewRoute:'fixed',reviewProvider:'fake',
      reviewModel:'test',reviewConsentVersion:warmConsent},
  ]) assert.ok(decode(value).issues?.length, JSON.stringify(value));
  assert.equal(decode({reviewEnabled:true,reviewCache:'warm',reviewRoute:'session',
    reviewRouteChosen:true,reviewConsentVersion:warmConsent}).issues, undefined);
});

test('review admission follows the consent version that matches the cache mode', () => {
  const base = {enabled:true,reviewEnabled:true,reviewCache:'safe',reviewRoute:'session',
    reviewConsentVersion:'full-transcript-v1'};
  assert.equal(configModule.reviewAdmitted(base), true);
  assert.equal(configModule.reviewAdmitted({...base,reviewConsentVersion:'full-transcript-warm-v1'}), false);
  assert.equal(configModule.reviewAdmitted({...base,reviewCache:'warm'}), false);
  assert.equal(configModule.reviewAdmitted({...base,reviewCache:'warm',
    reviewConsentVersion:'full-transcript-warm-v1'}), true);
  assert.equal(configModule.reviewAdmitted({...base,reviewCache:'warm',reviewRoute:'fixed',
    reviewConsentVersion:'full-transcript-warm-v1'}), false);
  assert.equal(configModule.reviewAdmitted({...base,reviewEnabled:false}), false);
});

test('store policy is explicitly per target and obeys activation flags', () => {
  assert.deepEqual(targetPolicy({enabled:false},'user'),{enabled:false,limit:2000,scan:true});
  assert.deepEqual(targetPolicy({memoryEnabled:false,securityScan:false},'memory'),{enabled:false,limit:3200,scan:false});
  assert.throws(()=>targetPolicy({},'../user'),{code:'memory/invalid-request'});
});
