// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { test } from '@jupyterlab/galata';
import type { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect } from '@playwright/test';

/**
 * A federated extension of the test site, its only plugin and the theme it adds.
 */
const EXTENSION = 'jupyterlab-night';
const PLUGIN_ID = 'jupyterlab-night:plugin';
const THEME = 'JupyterLab Night';

/**
 * The name of a copy of the extension, which provides the same plugin.
 */
const COPY = 'jupyterlab-night-copy';

/**
 * Add a copy of the extension to the site, under another package name, as when
 * two packages ship the same plugins.
 *
 * The copy is served from the files of the extension, with the names that its
 * webpack container uses changed, so that both containers load side by side.
 */
async function addExtensionCopy(page: IJupyterLabPageFixture): Promise<void> {
  await page.route('jupyter-lite.json', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const extensions = body['jupyter-config-data'].federated_extensions;
    const extension = extensions.find(
      ({ name }: { name: string }) => name === EXTENSION,
    );
    extensions.push({ ...extension, name: COPY });
    return route.fulfill({ response, body: JSON.stringify(body) });
  });

  await page.route(`**/extensions/${COPY}/**`, async (route) => {
    const url = route.request().url().replace(`/${COPY}/`, `/${EXTENSION}/`);
    const response = await route.fetch({ url });
    const body = (await response.text())
      // The name of the container in `window._JUPYTERLAB`.
      .replaceAll(`["${EXTENSION}"]`, `["${COPY}"]`)
      // The prefix that webpack uses to find the chunks it already loaded.
      .replaceAll(`"${EXTENSION}:"`, `"${COPY}:"`)
      // The global array that the chunks are pushed to.
      .replaceAll('webpackChunkjupyterlab_night', 'webpackChunkjupyterlab_night_copy');
    return route.fulfill({ response, body });
  });
}

test.describe('Duplicated plugins', () => {
  test.use({
    // Requests handled by the service worker bypass the routes.
    serviceWorkers: 'block',
    // The dialog takes the focus from the launcher, which the default waits for.
    waitForApplication: async ({ baseURL }, use) => {
      await use(async (page) => {
        await page.locator('#jupyterlab-splash').waitFor({ state: 'detached' });
      });
    },
  });

  test('Only the last declaration of an extension is used', async ({ page }) => {
    const extensionName = '@jupyterlite/p5-kernel-extension';
    await page.route('jupyter-lite.json', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const extensions = body['jupyter-config-data'].federated_extensions;
      const extension = extensions.find(
        ({ name }: { name: string }) => name === extensionName,
      );
      extension.disabledExtensions = ['superseded:plugin'];
      extensions.push({ ...extension, disabledExtensions: [PLUGIN_ID] });
      return route.fulfill({ response, body: JSON.stringify(body) });
    });

    await page.goto('lab/index.html');

    const data = await page.locator('#jupyter-config-data').textContent();
    const config = JSON.parse(data!);
    const declarations = config.federated_extensions.filter(
      ({ name }: { name: string }) => name === extensionName,
    );
    expect(declarations).toHaveLength(1);
    expect(declarations[0].disabledExtensions).toEqual([PLUGIN_ID]);
    expect(config.disabledExtensions).toContain(PLUGIN_ID);
    expect(config.disabledExtensions).not.toContain('superseded:plugin');
    await expect(page.getByText('Duplicated plugins', { exact: true })).toHaveCount(0);
  });

  test('The application starts and reports the duplicated plugins', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    await addExtensionCopy(page);

    await page.goto('lab/index.html');

    const dialog = page.locator('.jp-Dialog');
    await expect(dialog.locator('.jp-Dialog-header')).toHaveText('Duplicated plugins');
    await expect(dialog.getByRole('listitem')).toHaveText([
      `${PLUGIN_ID} (skipped from ${COPY}, loaded from ${EXTENSION})`,
    ]);
    expect(errors).toContain(
      `Plugin '${PLUGIN_ID}' provided by '${COPY}' was not registered because a plugin with the same id is already provided by '${EXTENSION}'.`,
    );

    await dialog.getByRole('button', { name: 'Ok' }).click();
    await expect(dialog).toHaveCount(0);

    // The plugin of the first extension is activated, and only once.
    const menu = await page.menu.openLocator('Settings>Theme');
    const themes = await menu!.locator('.lm-Menu-itemLabel').allInnerTexts();
    expect(themes.filter((theme) => theme === THEME)).toHaveLength(1);
  });
});
