async page => {
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const projectId = '74de4c42-3a46-4430-873c-9bcb42fdb287';
  const sessionId = '6682afe5-4f05-46f2-b7bf-338a5508b5f6';
  await page.addInitScript(({ projectId, sessionId }) => {
    if (!window.pideck) return;
    const original = window.pideck.invoke;
    const fixture = window.findVerification = { calls: [] };
    window.pideck.invoke = async (command, payload) => {
      fixture.calls.push({ command, payload });
      if (command === 'chat:reveal') {
        if (payload.entryId !== 1 || payload.sessionId !== sessionId) throw new Error('Unexpected jump target.');
        return original('chat:earlier', payload);
      }
      if (command === 'search:cancel') return;
      if (command !== 'search:query') return original(command, payload);
      if (!payload.requestId || payload.projectId !== projectId) throw new Error('Invalid search scope.');
      if (payload.mode === 'chat') {
        if (payload.sessionId !== sessionId) throw new Error('Wrong chat.');
        return { items: [{ messageId: 'old-turn', entryId: 1, timestamp: Date.parse('2026-11-07T05:03:00Z'), role: 'user',
          excerpt: 'An earlier coding request.' }] };
      }
      if (payload.query === 'failed' && !fixture.failed) { fixture.failed = true; throw new Error('Project is temporarily unavailable.'); }
      if (payload.query === 'delayed') {
        await new Promise(resolve => { fixture.release = resolve; });
        return { items: [{ path: 'stale.ts' }] };
      }
      if (payload.mode === 'code') return { items: [
        { path: 'example.ts', line: 30, excerpt: 'export const line30 = 30;' },
        { path: 'example.ts', line: 31, excerpt: 'export const line31 = 31;' },
        { path: 'lib/format.ts', line: 6, excerpt: 'return line.trimEnd();' },
        { path: 'src/preview/outline.ts', line: 204, excerpt: 'const line = editor.getLineNumber();' },
      ].filter(item => (!payload.pathFilter || item.path.includes(payload.pathFilter)) && (!payload.changedOnly || item.path === 'example.ts')) };
      const [needle, line] = payload.query.split(':');
      const [start, end] = (line ?? '').split('-').map(Number);
      return { items: ['example.ts', 'README.md', 'test/example.test.ts', 'src/Example row.tsx', 'src/components/Editor.tsx',
        'src/model.ts', 'test/fixtures/workspace.ts'].filter(path => !needle || needle === 'failed' || path.toLowerCase().includes(needle.toLowerCase()))
        .map(path => ({ path, line: start || undefined, endLine: end || undefined })) };
    };
  }, { projectId, sessionId });
  await page.evaluate(({ projectId, sessionId }) => {
    localStorage.clear(); sessionStorage.clear();
    const session = { id: sessionId, title: 'Review the status change', projectId, createdAt: 1, updatedAt: 2 };
    const messages = Array.from({ length: 12 }, (_, i) => ({ id: (i + 2) + ':0', entryId: i + 2,
      role: i % 2 ? 'assistant' : 'user', completed: true, timestamp: Date.parse('2026-11-07T05:04:00Z') + i * 10000,
      blocks: [{ type: 'text', text: i === 10 ? 'Review @example.ts#L30-L32 before changing anything.'
        : i === 11 ? 'The exported value is now **verified**. The remaining lines are unchanged.'
        : i % 2 ? 'The project is ready for review.' : 'Check the previous status.' }] }));
    const view = { status: 'idle', model: { provider: 'openai', id: 'fixture' }, thinking: 'high', messages, hasEarlier: true };
    localStorage.setItem('pideck-browser-fixture', JSON.stringify({ opened: true, configured: true, projectId,
      sessions: [session], views: { [sessionId]: view }, parents: {} }));
    localStorage.setItem('pideck.workspace.v1', JSON.stringify({ projectId, sessions: { [projectId]: sessionId }, navigation: true, reading: {}, reviewPaths: {} }));
  }, { projectId, sessionId });
  await page.setViewportSize({ width: 1300, height: 820 });
  await page.reload();
  const prompt = page.locator('#prompt');
  const finder = page.getByRole('dialog', { name: 'Find in workspace' });
  const input = finder.getByRole('combobox');
  const results = finder.getByRole('option');
  const suggestions = page.getByRole('listbox', { name: 'File suggestions' });
  const review = page.locator('#review-panel');
  const preview = review.locator('[data-file-preview="example.ts"]');
  const capture = async stage => page.screenshot({ path: 'output/playwright/pideck-find-' + stage + '.png' });
  const expectLine = async (line, stage) => {
    await review.getByText(line, { exact: true }).waitFor().catch(async error => {
      await capture('range-failure');
      throw new Error(stage + ' expected ' + line + ', saw ' + await review.locator('.review-actions').innerText() + '. ' + error.message);
    });
  };
  await prompt.fill('Check this after ');
  await prompt.press('Meta+p');
  await results.first().waitFor();
  await capture('files');
  await input.fill('delayed');
  await page.waitForFunction(() => window.findVerification.release);
  await input.fill('failed');
  await finder.getByText('Project is temporarily unavailable.', { exact: false }).waitFor();
  await finder.getByRole('button', { name: 'Retry' }).click();
  await results.first().waitFor();
  await page.evaluate(() => window.findVerification.release());
  if (!await page.evaluate(() => window.findVerification.calls.some(call => call.command === 'search:cancel'))
      || await finder.getByText('stale.ts').count()) throw new Error('Stale search response or missing cancellation.');
  await input.fill('example:30-32');
  await results.first().filter({ hasText: 'L30–32' }).waitFor();
  await input.press('ArrowDown');
  if (await results.nth(1).getAttribute('aria-selected') !== 'true') throw new Error('Arrow navigation failed.');
  await input.press('ArrowUp');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  if (!await finder.isVisible()) throw new Error('IME opened a file.');
  await input.press('Enter');
  await preview.locator('[data-selected-line]').first().waitFor();
  await review.getByText('L30–32', { exact: true }).waitFor();
  await capture('range');
  await review.getByRole('button', { name: 'Copy reference' }).click();
  await page.waitForFunction(() => document.body.dataset.copiedText === '@example.ts#L30-L32');
  await review.getByRole('button', { name: 'Add to prompt' }).click();
  if (await prompt.inputValue() !== 'Check this after @example.ts#L30-L32 ' || !await prompt.evaluate(e => document.activeElement === e))
    throw new Error('Review insertion lost the draft, caret or focus.');
  await review.getByRole('button', { name: 'Show diff' }).click();
  await review.locator('[data-line-type="change-deletion"][data-column-number]').first().click();
  await review.getByText('Path only', { exact: true }).waitFor();
  await review.getByRole('button', { name: 'Copy reference' }).click();
  await page.waitForFunction(() => document.body.dataset.copiedText === '@example.ts');
  const newLine = review.locator('[data-line-type="change-addition"][data-column-number]').first();
  await newLine.click();
  await expectLine('L1', 'Selecting the new line');
  await newLine.click();
  await page.waitForFunction(() => document.querySelector('.review-actions [role="status"]')?.textContent === '');
  await newLine.click();
  await expectLine('L1', 'Re-selecting the new line');
  const toggleReview = page.getByRole('button', { name: 'Changes', exact: true });
  await toggleReview.click();
  await toggleReview.click();
  await newLine.waitFor();
  await review.locator('[data-line-type="change-addition"][data-selected-line]').first().waitFor();
  await expectLine('L1', 'Restoring the selection on reopen');
  await review.getByRole('button', { name: 'Full file' }).click();
  await preview.locator('[data-selected-line]').first().waitFor();
  await expectLine('L1', 'Switching to the full file');
  await review.getByRole('button', { name: 'Show diff' }).click();
  await review.getByRole('button', { name: 'Full file' }).waitFor();
  await review.locator('[data-selected-line]').first().waitFor();
  await expectLine('L1', 'Switching back to the diff');
  await page.getByRole('button', { name: '@example.ts#L30-L32' }).click();
  await review.getByText('L30–32', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Changes', exact: true }).click();
  await prompt.fill('Check @ex');
  await suggestions.getByRole('option').first().waitFor();
  await capture('mention');
  await prompt.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await prompt.press('ArrowDown');
  await prompt.press('ArrowDown');
  await prompt.press('Tab');
  if (await prompt.inputValue() !== 'Check @"src/Example row.tsx" ') throw new Error('Mention completion lost a quoted path.');
  await prompt.fill('Compare ');
  await prompt.press('Meta+p');
  await input.fill('example row');
  await results.first().waitFor();
  await input.press('Shift+Enter');
  const picked = finder.getByRole('group', { name: 'Selected references' });
  await picked.getByRole('button', { name: 'Remove @"src/Example row.tsx"' }).waitFor();
  await input.fill('example:30-32');
  await results.first().filter({ hasText: 'L30–32' }).waitFor();
  await finder.getByRole('button', { name: 'Select for prompt' }).click();
  await input.press('Shift+Enter');
  await input.press('Shift+Enter');
  await finder.getByRole('button', { name: 'Code', exact: true }).click();
  await input.fill('line');
  await results.nth(3).waitFor();
  await results.nth(2).click({ modifiers: ['Shift'] });
  await picked.getByRole('button', { name: 'Remove @lib/format.ts#L6' }).waitFor();
  if (await picked.getByRole('button').count() !== 3) throw new Error('Reference selection lost a location or created duplicates.');
  await capture('batch');
  await picked.getByRole('button', { name: 'Remove @example.ts#L30-L32' }).click();
  await finder.getByRole('button', { name: 'Files', exact: true }).click();
  await input.fill('nothing-in-this-project');
  await finder.getByText('No matches found.').waitFor();
  await finder.getByRole('button', { name: 'Add 2 to prompt' }).click();
  if (await prompt.inputValue() !== 'Compare @"src/Example row.tsx" @lib/format.ts#L6 ') throw new Error('Batch insertion changed the selection order.');
  const undoKey = await page.evaluate(() => navigator.platform.startsWith('Mac') ? 'Meta' : 'Control');
  await prompt.press(undoKey + '+z');
  if (await prompt.inputValue() !== 'Compare ') throw new Error('Undo did not remove just the batch of references.');
  await prompt.press(undoKey + '+Shift+z');
  if (await prompt.inputValue() !== 'Compare @"src/Example row.tsx" @lib/format.ts#L6 ') throw new Error('Redo lost references.');
  await prompt.fill('Contact user@example.com');
  if (await suggestions.count()) throw new Error('Email opened file suggestions.');
  await prompt.fill('Verify @example:30');
  await suggestions.getByRole('option').first().waitFor();
  await prompt.press('Enter');
  if (await prompt.inputValue() !== 'Verify @example.ts#L30 ') throw new Error('Enter submitted a reference.');
  await page.keyboard.press('Meta+Shift+f');
  await input.fill('line');
  await results.nth(3).waitFor();
  await capture('code');
  const changes = finder.getByRole('button', { name: 'Changed files only' });
  await changes.click();
  await page.waitForFunction(() => document.querySelectorAll('#finder-results li').length === 2);
  await changes.click();
  await results.nth(3).waitFor();
  await finder.getByRole('button', { name: 'Match case' }).click();
  await finder.getByRole('button', { name: 'Filter by path' }).click();
  await finder.getByRole('textbox', { name: 'Path contains' }).fill('example');
  await page.waitForFunction(() => document.querySelectorAll('#finder-results li').length === 2);
  if (!await page.evaluate(() => window.findVerification.calls.some(call => call.command === 'search:query' &&
    call.payload.matchCase && call.payload.pathFilter === 'example'))) throw new Error('Search options did not reach the host.');
  await input.press('ArrowDown');
  const selectedPath = await finder.locator('[aria-selected="true"]').innerText();
  const priorCaret = await prompt.evaluate(e => [e.selectionStart, e.selectionEnd]);
  await input.press('Meta+Enter');
  if (await prompt.inputValue() !== 'Verify @example.ts#L30 @example.ts#L31 ') throw new Error('Modifier insertion failed. ' +
    JSON.stringify({ selectedPath, priorCaret, text: await prompt.inputValue(), dialog: await finder.isVisible() }));
  await page.getByRole('button', { name: 'Find in workspace' }).click();
  await results.nth(1).waitFor();
  if (await results.nth(1).getAttribute('aria-selected') !== 'true') throw new Error('Lost the last search location.');
  await input.press('Enter');
  const matches = page.getByRole('navigation', { name: 'Matches' });
  await matches.getByText('2 / 2', { exact: true }).waitFor();
  await review.getByText('L31', { exact: true }).waitFor();
  await matches.getByRole('button', { name: 'Previous match' }).click();
  await review.getByText('L30', { exact: true }).waitFor();
  await page.keyboard.press('Meta+g');
  await review.getByText('L31', { exact: true }).waitFor();
  await capture('matches');
  await matches.getByRole('button', { name: 'Back to results' }).click();
  await results.nth(1).waitFor();
  if (await results.nth(1).getAttribute('aria-selected') !== 'true') throw new Error('Back to results opened the wrong match.');
  await input.press('Escape');
  await matches.getByRole('button', { name: 'Dismiss matches' }).click();
  await page.getByRole('button', { name: 'Changes', exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('pideck-fixture-appearance', { detail: 'light' })));
  await page.keyboard.press('Meta+f');
  await input.fill('earlier');
  await results.first().waitFor();
  await capture('history');
  await input.press('Enter');
  await page.waitForFunction(() => document.activeElement?.dataset.messageId === 'old-turn');
  if (!await page.evaluate(() => CSS.highlights.has('conversation-match'))) throw new Error('Missing text highlight in the older turn.');
  await matches.getByRole('button', { name: 'Dismiss matches' }).click();
  if (await page.evaluate(() => CSS.highlights.has('conversation-match'))) throw new Error('Message highlight was not cleared.');
  await page.getByRole('button', { name: 'Latest' }).click();
  await page.setViewportSize({ width: 400, height: 650 });
  await page.keyboard.press('Meta+p');
  await input.fill('example:30');
  await results.first().waitFor();
  await capture('narrow');
  if (await finder.evaluate(el => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > innerWidth))
    throw new Error('Narrow search overflowed.');
  await input.press('Enter');
  await preview.locator('[data-selected-line]').first().waitFor();
  await review.getByRole('button', { name: 'Add to prompt' }).click();
  await page.waitForFunction(() => document.activeElement?.id === 'prompt' && !document.querySelector('#prompt').closest('[inert]'));
  if (await prompt.inputValue() !== 'Verify @example.ts#L30 @example.ts#L31 @example.ts#L30 ') throw new Error('Overlay lost the draft.');
  if (await page.evaluate(() => window.findVerification.calls.some(call => ['chat:start', 'chat:send', 'chat:continue'].includes(call.command))))
    throw new Error('Search or reference insertion submitted work.');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#prompt')?.value === 'Verify @example.ts#L30 @example.ts#L31 @example.ts#L30 ');
  const savedDraft = await prompt.inputValue();
  await page.evaluate(sessionId => {
    const state = JSON.parse(localStorage.getItem('pideck-browser-fixture'));
    state.views[sessionId].status = 'running';
    state.views[sessionId].queued = [{ id: 91, delivery: 'follow-up', preview: 'Preserve this queue item.' }];
    localStorage.setItem('pideck-browser-fixture', JSON.stringify(state));
  }, sessionId);
  await page.reload();
  await page.getByRole('button', { name: 'Edit message', exact: true }).click();
  const edit = page.getByRole('textbox', { name: 'Edit queued message' });
  await edit.fill('Inspect @ex');
  await suggestions.getByRole('option').first().waitFor();
  await edit.press('Escape');
  if (!await edit.isVisible() || await suggestions.count()) throw new Error('Dismissing suggestions ended a queue edit.');
  await edit.fill('Inspect @example:30-32');
  await suggestions.getByRole('option').first().click();
  if (await edit.inputValue() !== 'Inspect @example.ts#L30-L32 ') throw new Error('Queue completion lost the selected range.');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#prompt')?.value === 'Inspect @example.ts#L30-L32 ');
  await edit.press('Escape');
  await page.waitForFunction(draft => document.querySelector('#prompt')?.value === draft, savedDraft);
  await page.keyboard.press('Meta+n');
  await page.getByRole('button', { name: 'Find file', exact: false }).first().waitFor();
  await page.getByRole('button', { name: 'Reference a project file' }).click();
  await suggestions.getByRole('option').first().waitFor();
  const bounds = await suggestions.boundingBox();
  if (!bounds || bounds.y < 0 || bounds.y + bounds.height > 650) throw new Error('Suggestions outside the empty draft viewport.');
  await prompt.press('Escape');
  await prompt.fill('Preserve this text.');
  await prompt.selectText();
  await prompt.press('Meta+p');
  await input.fill('example:4');
  await results.first().waitFor();
  await input.press('Meta+Enter');
  if (await prompt.inputValue() !== 'Preserve this text. @example.ts#L4 ') throw new Error('Insertion overwrote selected text.');
  await prompt.evaluate(el => el.setSelectionRange(9, 9));
  await page.getByRole('button', { name: 'Reference a project file' }).click();
  await suggestions.getByRole('option').first().waitFor();
  await prompt.press('Tab');
  if (await prompt.inputValue() !== 'Preserve @example.ts this text. @example.ts#L4 '
      || await prompt.evaluate(el => el.selectionStart) !== 21) throw new Error('Reference broke mid-draft insertion.');
  if (errors.length) throw new Error(errors.join('\n'));
  return 'Workspace search flow passed: cancel, retry, ranges, diff, batch references, conversation jumps, narrow layout, draft recovery.';
}
