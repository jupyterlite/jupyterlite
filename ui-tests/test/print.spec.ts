// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { expect, test } from '@jupyterlab/galata';

test.describe('Print', () => {
  test('Print a notebook', async ({ page }) => {
    await page.goto('lab/index.html');
    await page.filebrowser.open('javascript.ipynb');
    await page.notebook.run();
    await page.menu.clickMenuItem('File>Print…');

    // There is no print dialog to close in a headless browser, so the frame
    // holding the printed page stays around.
    const printed = page.frameLocator('iframe[srcdoc]');
    await expect(printed.locator('.jp-Cell')).toHaveCount(11);
    await expect(printed.locator('h1')).toContainText('JavaScript in JupyterLite');
    await expect(printed.locator('.jp-InputArea-editor span').first()).toBeAttached();
    await expect(printed.locator('.jp-OutputArea-child').first()).toHaveText(
      'Out[1]:4',
    );
    await expect(printed.locator('.jp-OutputArea-child').nth(1)).toHaveText(
      'hello world',
    );
    await expect(printed.locator('mjx-container').first()).toBeAttached();
    await expect(printed.locator('link[href*="/themes/"]')).toHaveAttribute(
      'href',
      /theme-light-extension/,
    );
  });
});
