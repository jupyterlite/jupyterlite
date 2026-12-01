// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { expect, test } from '@playwright/test';

import { waitForConsoleToSettle } from './utils';

test.use({
  baseURL: 'http://localhost:8001',
  viewport: {
    width: 1024,
    height: 768,
  },
});

/**
 * This test uses the raw Playwright since the host page does not expose window.jupyterapp
 */
test.describe('Embed the REPL app', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('embed/index.html');
    await page
      .frameLocator('#repl')
      .getByText('A JavaScript kernel running in the browser')
      .first()
      .waitFor({ state: 'visible' });

    const frame = page.frame({ url: /repl\/index\.html/ });
    expect(frame).not.toBeNull();
    await waitForConsoleToSettle(frame!);
  });

  test('Page', async ({ page }) => {
    const imageName = 'embed-repl.png';
    // The prompt can move by one pixel, as its height depends on the browser timing
    expect(await page.screenshot({ animations: 'disabled' })).toMatchSnapshot(
      imageName.toLowerCase(),
      { maxDiffPixelRatio: 0.005 },
    );
  });
});
