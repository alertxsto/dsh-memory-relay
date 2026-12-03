import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { redact, withScratchWeb } from './m2/launch.mjs';

async function check({ http, launchUrl, memoryRoot, scratch }) {
  const modulePath = process.env.M0_BROWSER_MODULE;
  const executablePath = process.env.M0_BROWSER_EXE;
  assert.ok(modulePath && executablePath, 'set M0_BROWSER_MODULE and M0_BROWSER_EXE');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const browser = await chromium.launch({ executablePath, headless: true });
  const result = async (path, init = {}) => http('/api/dsh-memory/' + path, init);
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    const navigation = await page.goto(launchUrl).catch(() => null);
    assert.ok(navigation?.ok(), 'scratch browser navigation failed');
    for (const label of ['Continue', 'Configure later']) {
      const button = page.getByRole('button', { name: label, exact: true });
      if (await button.waitFor({ timeout: 3000 }).then(() => true, () => false)) await button.click();
    }
    await page.getByRole('button', { name: 'Account menu' }).click({ timeout: 15000 });
    await page.getByText('Settings', { exact: true }).click({ timeout: 10000 });
    await page.getByRole('button', { name: 'Memory', exact: true }).click({ timeout: 15000 });
    await page.getByRole('heading', { name: 'Memory' }).first().waitFor({ timeout: 15000 });
    for (const tab of ['Profile', 'Agent memory', 'Pending', 'Review']) {
      await page.getByRole('tab', { name: new RegExp('^' + tab) }).click();
    }
    await page.getByRole('tab', { name: /^Agent memory/ }).click();
    const editor = page.getByLabel('Agent notes');
    await editor.waitFor({ timeout: 10000 });
    await editor.fill('Owner typed synthetic entry.');
    const save = page.getByRole('button', { name: 'Save', exact: true });
    let enabled = false;
    for (let i = 0; i < 100 && !enabled; i++) { enabled = await save.isEnabled(); if (!enabled) await new Promise(r => setTimeout(r, 50)); }
    assert.ok(enabled, 'Save never became enabled after an edit');
    const changed = await result('state');
    const before = await changed.json();
    if (process.env.M8_DEBUG === '1') {
      console.log(await page.locator('body').innerText().then(text => text.slice(0, 2200)));
      console.log(await page.locator('button').evaluateAll(nodes => nodes.map(node => [node.textContent?.trim().slice(0, 40), node.disabled])));
      console.log('editor value:', JSON.stringify(await editor.inputValue()).slice(0, 200));
    }
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    for (let i = 0; i < 80; i++) {
      const now = await (await result('state')).json();
      if (now.stores.memory.text === 'Owner typed synthetic entry.\n') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const after = await (await result('state')).json();
    assert.equal(after.stores.memory.text, 'Owner typed synthetic entry.\n');
    await page.getByRole('tab', { name: /^Review/ }).click();
    await page.getByText('Self-improvement review').first().waitFor({ timeout: 10000 });
    const consoleProblems = [];
    page.on('console', message => { if (message.type() === 'error') consoleProblems.push(message.text()); });
    await page.reload();
    await page.getByRole('heading', { name: 'Memory' }).first().waitFor({ timeout: 10000 }).catch(() => {});
    console.log('UI: owner Settings section mounted, all four tabs opened, and an editor save committed through the real form.');
    console.log('Owner editor committed memory revision ' + before.stores.memory.revision.slice(0, 12) + ' -> ' + after.stores.memory.revision.slice(0, 12));
  } catch (error) {
    throw new Error(redact(error.stack ?? String(error)));
  } finally { await browser.close(); }
}

try {
  await withScratchWeb(check);
} catch (error) { console.error(redact(String(error))); process.exitCode = 1; }