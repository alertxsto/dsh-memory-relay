import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const scratch = resolve(process.argv[2]);
assert.ok(scratch.startsWith(resolve('.scratch')+'/'), 'only a workspace scratch home is eligible');
const log = await readFile(join(scratch,process.env.M0_SERVER_LOG || 'server.log'),'utf8');
const printed = log.match(/^dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?\S+)$/m)?.[1];
assert.ok(printed, 'no scratch loopback URL');
const launchUrl = new URL(printed);
assert.equal(launchUrl.hostname,'127.0.0.1');
assert.notEqual(launchUrl.port,'3080');
const path = '/api/dsh-memory/m0';
const base = launchUrl.origin+path;
const anonymous = await fetch(base);
assert.equal(anonymous.status,401);
const init = await fetch(launchUrl,{redirect:'manual'});
const cookie = init.headers.getSetCookie()[0]?.split(';')[0];
assert.ok(cookie,'scratch login did not mint cookie');
const authorized = { headers:{Cookie:cookie} };
const beforeResponse = await fetch(base,authorized);
assert.equal(beforeResponse.status,200);
const before = await beforeResponse.json();
assert.equal(before.root,join(scratch,'profiles/memory-dev/memories'));
assert.equal(before.skillRoot,join(scratch,'skills'));
assert.equal(before.skillDiscovered,true);
assert.ok(Number.isInteger(before.calls));
assert.equal(before.value.success,true);
assert.equal(before.value.summary,'M0 structured result');
const unknown = await fetch(base,{...authorized,method:'PUT'});
assert.equal(unknown.status,404);
const mutation = await fetch(base+'/mutation',{...authorized,method:'POST',body:'{}',signal:AbortSignal.timeout(12000)});
assert.equal(mutation.status,200);
const turn = await mutation.json();
assert.equal(turn.reason,'completed',JSON.stringify(turn));
assert.equal(turn.captured,true);
assert.equal(turn.promptMarker,true);
assert.equal(turn.toolVisible,true);
for(const type of ['turn/start','user/message','assistant/message','turn/end']) assert.ok(turn.events.includes(type));
console.log('HTTP anonymous GET 401; owner GET/POST 200; owner PUT 404');
console.log('Scratch roots, structured output, built prompt/tool, and completed event boundary verified.');
if (process.env.M0_BROWSER_MODULE && process.env.M0_BROWSER_EXE) {
  const { chromium } = await import(pathToFileURL(resolve(process.env.M0_BROWSER_MODULE)));
  const browser = await chromium.launch({executablePath:process.env.M0_BROWSER_EXE,headless:true});
  try {
    const page = await browser.newPage({locale:'en-US'});
    const goto = await page.goto(launchUrl.toString()).catch(() => null);
    assert.ok(goto?.ok(),'scratch browser navigation failed');
    if (process.env.M0_BROWSER_DEBUG) {
      await page.locator('button').first().waitFor({timeout:10000}).catch(()=>{});
      console.log(await page.locator('body').innerText().then(text=>text.slice(0,2500)));
      console.log(await page.locator('button').evaluateAll(elements=>elements.slice(0,35).map(e=>[e.textContent?.trim(),e.getAttribute('aria-label'),e.getAttribute('title')])));
    }
    for (const label of ['Continue','Configure later']) {
      const button=page.getByRole('button',{name:label,exact:true});
      if(await button.waitFor({timeout:3000}).then(()=>true,()=>false)) await button.click();
    }
    await page.getByRole('button',{name:'Account menu'}).click({timeout:10000});
    await page.getByText('Settings', {exact:true}).click({timeout:10000});
    await page.getByRole('button',{name:'Memory probe',exact:true}).click({timeout:10000});
    await page.getByRole('heading',{name:'Memory runtime probe'}).waitFor({timeout:10000});
    await page.waitForFunction(()=>document.querySelector('#memory-probe-snapshot')?.textContent?.includes('"status":"ready"'));
    const snapshot = JSON.parse(await page.locator('#memory-probe-snapshot').textContent());
    assert.equal(snapshot.writable,true);
    assert.equal(snapshot.value.reviewEnabled,false);
    await page.getByRole('button',{name:'Probe volatile update'}).click();
    await page.waitForFunction(()=>document.querySelector('#memory-probe-result')?.textContent?.includes('"stale"'));
    assert.deepEqual(JSON.parse(await page.locator('#memory-probe-result').textContent()),{value:true,stale:false});
    const after = await (await fetch(base,authorized)).json();
    assert.equal(after.instance,before.instance);
    assert.equal(after.reviewEnabled,true);
    assert.equal(after.reviewModel,'fixture');
    console.log('Browser: Settings slot, exact writable namespace, atomic update and stale-fence rejection without remount verified.');
  } catch(error) {
    // Avoid printing navigation URLs, cookies or attach traces.
    throw new Error(String(error).replace(/https?:\/\/[^\s]+/g,'<scratch-url>'));
  } finally { await browser.close(); }
}
if (process.env.M0_TEARDOWN==='1') {
  const response = await fetch(base+'/teardown',{...authorized,method:'POST',body:'{}'});
  assert.equal(response.status,200);
  const deadline=Date.now()+4000;
  while(Date.now()<deadline) {
    const status=(await fetch(base,authorized)).status;
    if(status===404) break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.equal((await fetch(base,authorized)).status,404);
  assert.match(await readFile(join(scratch,process.env.M0_SERVER_LOG || 'server.log'),'utf8'), /M0 teardown: tool and prompt gone/);
  console.log('Fixture disposal removed tool, prompt and exact Fetch routes.');
}
