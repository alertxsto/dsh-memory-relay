import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { redact, withScratchWeb } from './m2/launch.mjs';

async function check({ http, request, launchUrl }) {
  const modulePath = process.env.M0_BROWSER_MODULE;
  const executablePath = process.env.M0_BROWSER_EXE;
  assert.ok(modulePath && executablePath, 'set M0_BROWSER_MODULE and M0_BROWSER_EXE');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const browser = await chromium.launch({ executablePath, headless: true });
  const result = async (path, init = {}) => http('/api/dsh-memory/' + path, init);
  const timeout = 10000;
  const waitFor = (locator, state = 'visible') => locator.waitFor({ state, timeout });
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
    const panel = page.getByRole('tabpanel', { name: 'Review' });
    const enabledReview = panel.getByRole('switch', { name: 'Self-improvement review' });
    const sessionRoute = panel.getByRole('radio', { name: /session.*current provider and model/i });
    const fixedRoute = panel.getByRole('radio', { name: /fixed provider and model/i });
    const manual = panel.getByRole('radio', { name: /^Manual/ });
    const automatic = panel.getByRole('radio', { name: /^Automatic/ });
    const provider = panel.getByRole('textbox', { name: 'Provider', exact: true });
    const model = panel.getByRole('textbox', { name: 'Model', exact: true });
    const saveReview = panel.getByRole('button', { name: 'Save review settings', exact: true });
    const runReview = panel.getByRole('button', { name: 'Run review now', exact: true });
    const safeCache = panel.getByRole('radio', { name: /^Safe/ });
    const warmCache = panel.getByRole('radio', { name: /^Warm/ });
    const offBanner = panel.getByText(/sends nothing until you opt in and save/i);
    const manualBanner = panel.getByText(/nothing is sent until you run a review/i);
    const consent = panel.getByRole('checkbox', { name: /I understand and consent/i });
    const refreshReview = async () => {
      await page.getByRole('tab', { name: /^Pending/ }).click();
      await page.getByRole('button', { name: 'Refresh pending', exact: true }).click({ timeout });
      await page.getByRole('tab', { name: /^Review/ }).click();
    };

    await waitFor(offBanner);
    assert.ok(await sessionRoute.isChecked(), 'first opt-in should use the session route');
    assert.ok(await automatic.isChecked(), 'first opt-in should preselect automatic mode');
    assert.equal(await provider.count(), 0);
    assert.equal(await model.count(), 0);
    assert.ok(await runReview.isDisabled());
    await enabledReview.click();
    await manual.check();
    await waitFor(consent);
    await waitFor(panel.getByText(/full transcript.*including tool calls and their results/i));
    await waitFor(panel.getByText(/saved review session linked to its parent.*DSH cannot delete/i));
    await waitFor(panel.getByText(/redaction matches known patterns and may miss/i));
    await waitFor(panel.getByRole('checkbox', { name: /consent.*session.*current provider and model/i }));
    assert.ok(await offBanner.isVisible(), 'editing opt-in must not hide the saved off banner');
    assert.equal(await manualBanner.count(), 0, 'draft manual settings must not show a saved-route banner');
    assert.ok(await saveReview.isDisabled(), 'explicit consent must gate save');
    assert.ok(await safeCache.isChecked(), 'safe cache is the default');
    assert.equal(await warmCache.isDisabled(), false, 'the session route must offer the warm cache');

    // Warm is opt-in and changes both the privacy copy and the consent text.
    await warmCache.check();
    await waitFor(panel.getByText(/Literal transcript and the parent tool surface/i));
    await waitFor(panel.getByText(/literal transcript through the latest eligible completed turn.*no filtering/i));
    await waitFor(panel.getByText(/Secret scanning still runs/i));
    await waitFor(panel.getByRole('checkbox', { name: /literal transcript, including tool calls and results/i }));
    assert.ok(await saveReview.isDisabled(), 'warm consent must gate save');
    await safeCache.check();
    await waitFor(panel.getByText(/Curated seed and review-scoped tools/i));
    await waitFor(consent);

    const limits = [
      ['Completed turns per memory review', '2'],
      ['Tool calls per skill review', '4'],
      ['Review tool-call budget', '3'],
      ['Review step budget', '5'],
      ['Maximum transcript size (bytes)', '65536'],
    ];
    for (const [name, value] of limits) await panel.getByRole('spinbutton', { name, exact: true }).fill(value);
    const { id } = await request({ operation: 'create', alias: 'primary' });
    const completeTurn = async (marker) => {
      assert.equal((await request({ operation: 'turn', alias: 'primary', marker })).reason, 'completed');
    };
    await consent.check();
    await saveReview.click({ timeout });
    await waitFor(manualBanner.filter({ hasText: /session.*current provider and model/i }));
    await waitFor(offBanner, 'hidden');
    await completeTurn('M2 review browser first turn');
    await refreshReview();
    await waitFor(panel.getByText(new RegExp(`Session ${id}, turn 1`)));
    await request({ operation: 'script-review', responses: ['Nothing to save'] });
    await runReview.click({ timeout });
    const recent = panel.locator('section').filter({ hasText: /Recent reviews/ });
    const noChanges = recent.getByRole('listitem').filter({ hasText: 'No changes' });
    await waitFor(noChanges);
    assert.match(await noChanges.innerText(), /\bCompleted\b/);
    assert.doesNotMatch(await noChanges.innerText(), /\bSkipped\b/);

    await fixedRoute.check();
    await waitFor(panel.getByText(/Warm cache requires the session route/i));
    assert.ok(await warmCache.isDisabled(), 'warm cache must be disabled on the fixed route');
    assert.ok(await safeCache.isChecked(), 'a fixed destination must use the safe cache');
    await provider.fill('memory-m2-fixture');
    await model.fill('fixture');
    await waitFor(panel.getByRole('checkbox', { name: /consent.*memory-m2-fixture\/fixture/i }));
    assert.ok(await manualBanner.filter({ hasText: /session.*current provider and model/i }).isVisible());
    assert.ok(await saveReview.isDisabled(), 'changing routes requires fresh consent');
    await completeTurn('M2 review browser second turn');
    await consent.check();
    await saveReview.click({ timeout });
    await waitFor(manualBanner.filter({ hasText: 'memory-m2-fixture/fixture' }));
    await waitFor(panel.getByText(new RegExp(`Session ${id}, turn 2`)));
    await request({ operation: 'script-review', responses: [
      { name: 'memory', args: { target: 'memory', operations: [{ action: 'add', content: 'Owner typed synthetic entry.' }] } },
      null,
    ] });
    await runReview.click({ timeout });
    const progress = panel.getByRole('status').filter({ hasText: /Review .+ · running · 1\/3 tool calls/i });
    await waitFor(progress);
    const reviewState = (await (await result('state')).json()).review;
    assert.ok(reviewState.progress?.jobId);
    assert.ok((await progress.innerText()).includes(reviewState.progress.jobId));
    const captureBy = Date.now() + timeout;
    let captured;
    do {
      ({ captured } = await request({ operation: 'captured-review' }));
      if (captured.length === 2) break;
      assert.ok(Date.now() < captureBy, 'review never reached the blocked scripted continuation');
      await delay(50);
    } while (true);
    assert.equal(captured[1].sessionId, captured[0].sessionId);
    assert.equal(captured[1].parentSession, id);
    assert.equal(await panel.getByRole('button', { name: /cancel/i }).count(), 0);

    // Reopening the panel reads active progress and saved fields from the host.
    await refreshReview();
    await waitFor(progress);
    assert.ok((await progress.innerText()).includes(reviewState.progress.jobId));
    assert.ok(await fixedRoute.isChecked());
    assert.ok(await manual.isChecked());
    for (const [name, value] of limits) {
      assert.equal(await panel.getByRole('spinbutton', { name, exact: true }).inputValue(), value);
    }

    await enabledReview.click();
    assert.ok(await manualBanner.isVisible(), 'draft opt-out must not hide the saved manual banner');
    assert.equal(await offBanner.count(), 0);
    await saveReview.click({ timeout });
    await waitFor(offBanner);
    await waitFor(manualBanner, 'hidden');
    await waitFor(progress, 'hidden');
    assert.ok(await runReview.isDisabled());
    const stopBy = Date.now() + timeout;
    while ((await request({ operation: 'review-session', reviewId: captured[1].sessionId })).live) {
      assert.ok(Date.now() < stopBy, 'saving opt-out did not dispose the blocked review');
      await delay(50);
    }

    // Warm cache is opt-in on the session route; its recent row must show the hit.
    await enabledReview.click();
    await sessionRoute.check();
    await warmCache.check();
    await waitFor(panel.getByRole('checkbox', { name: /literal transcript, including tool calls and results/i }));
    await consent.check();
    await saveReview.click({ timeout });
    await waitFor(manualBanner.filter({ hasText: /session.*current provider and model/i }));
    await completeTurn('M2 review browser warm turn');
    await refreshReview();
    await waitFor(panel.getByText(new RegExp(`Session ${id}, turn 3`)));
    await request({ operation: 'script-review', cache: 'warm', responses: ['Nothing to save'] });
    await runReview.click({ timeout });
    const cacheRead = recent.getByText(/Cache read/);
    await waitFor(cacheRead);
    assert.match(await cacheRead.innerText(), /Cache read 2,048 tokens/);
    assert.equal(await recent.getByText(/Cache miss/).count(), 0);
    console.log('Review UI: recent rows show the warm cache read and no cache label on safe rows.');
    console.log('Review UI: saved consent and route banners, cadence and budgets, read-only progress, opt-out, and no-change outcome.');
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