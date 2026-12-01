// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { test } from '@jupyterlab/galata';

import { expect } from '@playwright/test';

/**
 * Custom waitForApplication that does not depend on the title of the launcher,
 * as Galata waits for a tab named "Launcher" and the title is translated
 */
async function translatedWaitForApplication({ baseURL }, use, testInfo) {
  const waitIsReady = async (page): Promise<void> => {
    await page.waitForSelector('.jp-LauncherCard');
  };
  await use(waitIsReady);
}

test.use({
  waitForApplication: translatedWaitForApplication,
});

test.describe('Translation Tests', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('lab/index.html');
  });

  test('Switch to French', async ({ page }) => {
    const menuItem = 'Settings>Language>French (France) - Français (France)';
    await page.menu.clickMenuItem(menuItem);

    await page.locator('text="Change and reload"').click();

    await page.waitForLoadState();
    await page.waitForSelector('text="Lanceur"');

    // Language settings should be persisted on page reload
    await page.reload();
    expect(await page.locator('text="Lanceur"').first().isVisible()).toBeTruthy();
  });
});
