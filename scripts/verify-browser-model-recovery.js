async page => {
  const projectId = '74de4c42-3a46-4430-873c-9bcb42fdb287';
  const retiredId = '49322af3-72b1-4ed6-8b0c-1a13f45c7dec';
  const restrictedId = '3623451f-cd3c-4f04-8881-237b03ddccda';
  const disconnectedId = '194c82b6-c890-40b4-ae80-717a7664ea6a';
  const previous = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
  const viewport = page.viewportSize();
  const composer = page.locator('.composer');
  const status = page.locator('.composer-status');
  const model = composer.getByRole('button', { name: 'Model', exact: true });
  const replacement = status.getByRole('button', { name: 'Choose another model', exact: true });
  const prompt = composer.getByRole('textbox', { name: 'Message Pideck', exact: true });
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  const picker = page.getByRole('region', { name: 'Choose a model', exact: true });
  const search = picker.getByRole('searchbox', { name: 'Search models', exact: true });
  const settings = page.getByRole('dialog', { name: 'Model providers' });
  const draft = 'Keep this draft while changing the model.';

  async function openReplacement() {
    await replacement.press('Enter');
    await search.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search models');
  }

  try {
    await page.evaluate(({ projectId, retiredId, restrictedId, disconnectedId }) => {
      localStorage.clear(); sessionStorage.clear();
      localStorage.setItem('pideck.workspace.v1', JSON.stringify({
        projectId, sessions: { [projectId]: retiredId }, navigation: true, model: 'openai/retired-fixture',
      }));
      const sessions = [
        [retiredId, 'Retired model', { provider: 'openai', id: 'retired-fixture' }],
        [restrictedId, 'Restricted model', { provider: 'openai', id: 'restricted-fixture' }],
        [disconnectedId, 'Disconnected provider', { provider: 'other', id: 'disconnected-fixture' }],
      ];
      const available = { provider: 'openai', providerName: 'Fixture API Services', id: 'fixture', name: 'Fixture model',
        configured: true, thinking: ['off', 'low', 'high'], supportsImages: true };
      localStorage.setItem('pideck-browser-fixture', JSON.stringify({
        opened: true, configured: true, projectId, parents: {},
        sessions: sessions.map(([id, title], index) => ({ id, title, projectId, createdAt: index + 1, updatedAt: index + 1 })),
        views: Object.fromEntries(sessions.map(([id, , model]) => [id, { model, thinking: 'off', status: 'idle', messages: [] }])),
        modelCatalog: [available, { ...available, id: 'restricted-fixture', name: 'Restricted fixture', configured: false },
          { ...available, provider: 'other', providerName: 'Another provider', id: 'disconnected-fixture',
            name: 'Disconnected fixture', configured: false }],
      }));
    }, { projectId, retiredId, restrictedId, disconnectedId });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await page.locator(`#nav-session-${retiredId}[aria-current="true"]`).waitFor();
    await replacement.waitFor();
    await prompt.fill(draft);
    if (!await send.isDisabled()) throw new Error('The retired model could still send the draft.');
    if (await model.getAttribute('popovertarget') !== await replacement.getAttribute('popovertarget')) {
      throw new Error('Model recovery did not reuse the composer picker.');
    }
    await openReplacement();
    await search.fill('API Services');
    const option = picker.getByRole('group', { name: 'Fixture API Services models', exact: true })
      .getByRole('button', { name: 'Fixture model · Fixture API Services · Supports images', exact: true });
    await option.waitFor();
    await page.screenshot({ path: 'output/playwright/pideck-model-recovery.png' });
    await search.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await page.reload();
    await replacement.waitFor();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pideck.workspace.v1')).model);
    if (saved !== 'openai/retired-fixture' || await prompt.inputValue() !== draft || await settings.count()) {
      throw new Error('Opening the picker changed the saved model or draft or opened connection settings.');
    }
    await openReplacement();
    await option.click();
    await replacement.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('pideck.workspace.v1')).model === 'openai/fixture');
    if (await prompt.inputValue() !== draft || !await send.isEnabled()
      || !(await model.getAttribute('aria-description'))?.startsWith('Fixture API Services · Fixture model')) {
      throw new Error('Choosing a replacement lost the draft, left send blocked or omitted the canonical provider name.');
    }
    await search.press('Escape');

    await page.locator(`#nav-session-${restrictedId}`).click();
    await replacement.waitFor();
    await openReplacement();
    await option.waitFor();
    await search.press('Escape');
    await picker.waitFor({ state: 'hidden' });

    await page.locator(`#nav-session-${disconnectedId}`).click();
    const connect = status.getByRole('button', { name: 'Connect Another provider', exact: true });
    await connect.click();
    await settings.waitFor();
    await page.waitForFunction(() => document.querySelector('.provider-dialog select')?.value === 'other');
    await settings.getByRole('button', { name: 'Close settings' }).click();
    await settings.waitFor({ state: 'hidden' });
    if (!await connect.evaluate(button => document.activeElement === button)) {
      throw new Error('Closing provider settings did not restore the replacement connection trigger.');
    }
    return 'Model recovery flow passed: retired and account-unavailable models open the existing picker, explicit choices preserve drafts, canonical provider names are searchable, and disconnected accounts retain connection settings.';
  } finally {
    await page.evaluate(previous => {
      localStorage.clear(); sessionStorage.clear();
      for (const [key, value] of Object.entries(previous.local)) localStorage.setItem(key, value);
      for (const [key, value] of Object.entries(previous.session)) sessionStorage.setItem(key, value);
    }, previous);
    if (viewport) await page.setViewportSize(viewport);
    await page.reload();
  }
}
