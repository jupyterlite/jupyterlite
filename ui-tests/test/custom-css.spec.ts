// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { expect, test } from '@playwright/test';

import type { Page } from '@playwright/test';

/**
 * Get the value of the CSS variable set by the custom.css files of the UI tests.
 */
async function customCSSValue(page: Page): Promise<string> {
  return page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--jupyterlite-ui-tests-custom-css')
      .trim(),
  );
}

test.describe('Custom CSS', () => {
  test('should load the root custom.css', async ({ page }) => {
    await page.goto('lab/index.html');
    await page.locator('.jp-Launcher').waitFor({ state: 'visible' });

    expect(await customCSSValue(page)).toBe('root');
  });

  test('should load the custom.css of an app after the root one', async ({ page }) => {
    await page.goto('repl/index.html');
    await page.locator('.jp-CodeConsole').waitFor({ state: 'visible' });

    expect(await customCSSValue(page)).toBe('repl');
  });
});
