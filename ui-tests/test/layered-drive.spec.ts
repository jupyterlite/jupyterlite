// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { Buffer } from 'buffer';

import { test, type IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect, type Locator } from '@playwright/test';

import {
  copyAndPasteItem,
  createNewDirectory,
  deleteItem,
  duplicateItem,
  fileBrowserItem,
  listedNames,
  openDirectory,
  renameItem,
  type UploadFile,
  uploadFiles,
} from './utils';

/**
 * Custom waitForApplication that doesn't depend on the launcher, since it is
 * not the current tab when the page opens or restores a document
 */
async function layeredDriveWaitForApplication({ baseURL }, use, testInfo) {
  const waitIsReady = async (page): Promise<void> => {
    await page.locator('#jupyterlab-splash').waitFor({ state: 'detached' });
    await page.locator('.jp-DirListing-item').first().waitFor();
  };
  await use(waitIsReady);
}

/**
 * Locate the editor of the file with the given name
 */
function editor(page: IJupyterLabPageFixture, name: string): Locator {
  return page
    .getByRole('main')
    .getByRole('tabpanel', { name, exact: true })
    .locator('.cm-content');
}

/**
 * Expect the editor of a file to show the given text
 */
async function expectEditorText(
  page: IJupyterLabPageFixture,
  name: string,
  text: string,
): Promise<void> {
  await expect(editor(page, name).locator('.cm-line')).toHaveText(text.split('\n'));
}

/**
 * Get the text of a file served with the site
 */
async function serverText(page: IJupyterLabPageFixture, path: string): Promise<string> {
  const response = await page.request.get(`files/${path}`);
  expect(response.ok()).toBe(true);
  return response.text();
}

/**
 * Create a small text file to upload
 */
function textFile(name: string): UploadFile {
  const content = Buffer.from(`content of ${name}`);
  return {
    name,
    mimeType: 'text/plain',
    base64: content.toString('base64'),
    size: content.length,
  };
}

/**
 * The browser storage of an older version, which stored a file of a server
 * directory without an entry for the directory
 */
function legacyStorageState(baseURL: string) {
  const date = new Date(0).toISOString();
  const file = {
    name: 'legacy.txt',
    path: 'data/legacy.txt',
    last_modified: date,
    created: date,
    format: 'text',
    mimetype: 'text/plain',
    content: 'legacy',
    size: 6,
    writable: true,
    type: 'file',
  };
  return {
    cookies: [],
    origins: [
      {
        origin: new URL(baseURL).origin,
        localStorage: [],
        indexedDB: [
          {
            // the name ends with the base URL of the site
            name: 'JupyterLite Storage - /',
            version: 1,
            stores: [
              {
                name: 'files',
                autoIncrement: false,
                indexes: [],
                records: [{ key: file.path, value: file }],
              },
            ],
          },
        ],
      },
    ],
  };
}

test.use({ waitForApplication: layeredDriveWaitForApplication });

test.describe('Layered Drive Tests', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('lab/index.html');
  });

  test('A saved server file hides the original until it is deleted', async ({
    page,
  }) => {
    const name = 'README.md';
    const original = await serverText(page, name);
    const tab = page.activity.getTabLocator(name);

    await page.filebrowser.open(name);
    await expectEditorText(page, name, original);

    await editor(page, name).fill('changed');
    await expect(tab).toHaveClass(/jp-mod-dirty/);
    await page.menu.clickMenuItem('File>Save Markdown File');
    await expect(tab).not.toHaveClass(/jp-mod-dirty/);

    await page.reload();
    await expect(fileBrowserItem({ page, name })).toHaveCount(1);
    await page.filebrowser.open(name);
    await expectEditorText(page, name, 'changed');

    // the document closes when the file is deleted
    await deleteItem({ page, name });
    await expect(tab).toHaveCount(0);
    await page.filebrowser.open(name);
    await expectEditorText(page, name, original);

    // deleting a server file does nothing
    await deleteItem({ page, name });
    await expect(tab).toHaveCount(0);
    await page.filebrowser.refresh();
    await expect(fileBrowserItem({ page, name })).toHaveCount(1);
    await page.filebrowser.open(name);
    await expectEditorText(page, name, original);
  });

  test('A new file in a server directory shows next to the server files', async ({
    page,
  }) => {
    const rootNames = await listedNames(page);

    await openDirectory({ page, name: 'data' });
    await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
    const serverNames = await listedNames(page);

    await page.menu.clickMenuItem('File>New>Text File');
    await expect
      .poll(() => listedNames(page))
      .toEqual([...serverNames, 'untitled.txt'].sort());

    // the directory is listed once
    await page.filebrowser.openHomeDirectory();
    await expect.poll(() => listedNames(page)).toEqual(rootNames);
  });

  test('A new file in a nested server directory keeps the server items of its parents', async ({
    page,
  }) => {
    const rootNames = await listedNames(page);

    await openDirectory({ page, name: 'pyodide' });
    await expect(fileBrowserItem({ page, name: 'data' })).toBeVisible();
    const parentNames = await listedNames(page);

    await openDirectory({ page, name: 'data' });
    await expect(fileBrowserItem({ page, name: 'nations.json' })).toBeVisible();
    const serverNames = await listedNames(page);

    await uploadFiles(page, [textFile('stored.txt')]);
    await expect
      .poll(() => listedNames(page))
      .toEqual([...serverNames, 'stored.txt'].sort());

    // the two directories are now also in the browser storage
    await page.filebrowser.openHomeDirectory();
    await expect.poll(() => listedNames(page)).toEqual(rootNames);
    await openDirectory({ page, name: 'pyodide' });
    await expect.poll(() => listedNames(page)).toEqual(parentNames);
  });

  test('Deleting a server directory only deletes its stored items', async ({
    page,
  }) => {
    const rootNames = await listedNames(page);

    await openDirectory({ page, name: 'data' });
    await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
    const serverNames = await listedNames(page);

    await uploadFiles(page, [textFile('stored.txt')]);
    await expect
      .poll(() => listedNames(page))
      .toEqual([...serverNames, 'stored.txt'].sort());
    await page.filebrowser.openHomeDirectory();

    await deleteItem({ page, name: 'data' });
    await page.filebrowser.refresh();
    await expect.poll(() => listedNames(page)).toEqual(rootNames);

    await openDirectory({ page, name: 'data' });
    await expect.poll(() => listedNames(page)).toEqual(serverNames);
  });

  test('Saving a file as a new file in a server directory keeps it open', async ({
    page,
  }) => {
    const original = await serverText(page, 'README.md');

    await page.filebrowser.open('README.md');
    await expectEditorText(page, 'README.md', original);
    await page.menu.clickMenuItem('File>Save Markdown File As…');
    const dialog = page.locator('.jp-Dialog');
    await dialog.getByRole('textbox').fill('data/notes.md');
    await dialog.getByRole('button', { name: 'Save' }).click();

    await openDirectory({ page, name: 'data' });
    await expect(fileBrowserItem({ page, name: 'notes.md' })).toBeVisible();
    await expectEditorText(page, 'notes.md', original);
    await expect(page.activity.getTabLocator('README.md')).toHaveCount(0);
    await expect(page.activity.getTabLocator('data')).toHaveCount(0);
  });

  test('Renaming a server item makes a copy and keeps the original', async ({
    page,
  }) => {
    const original = await serverText(page, 'README.md');
    const rootNames = await listedNames(page);

    await openDirectory({ page, name: 'data' });
    await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
    const dataNames = await listedNames(page);
    await page.filebrowser.openHomeDirectory();

    await renameItem({ page, name: 'README.md', newName: 'renamed.md' });
    await expect(fileBrowserItem({ page, name: 'renamed.md' })).toBeVisible();
    await renameItem({ page, name: 'data', newName: 'renamed-data' });
    await expect
      .poll(() => listedNames(page))
      .toEqual([...rootNames, 'renamed.md', 'renamed-data'].sort());

    await page.filebrowser.open('renamed.md');
    await expectEditorText(page, 'renamed.md', original);

    await openDirectory({ page, name: 'renamed-data' });
    await expect.poll(() => listedNames(page)).toEqual(dataNames);
  });

  test('Renaming a server file to the name of a stored file replaces it', async ({
    page,
  }) => {
    const name = 'stored.txt';
    const original = await serverText(page, 'README.md');
    const rootNames = await listedNames(page);

    await page.menu.clickMenuItem('File>New>Text File');
    await editor(page, 'untitled.txt').fill('stored');
    await page.keyboard.press('ControlOrMeta+s');
    const dialog = page.locator('.jp-Dialog');
    await dialog.getByRole('textbox').fill(name);
    await dialog.getByRole('button', { name: 'Rename and Save' }).click();
    await expect(page.activity.getTabLocator(name)).not.toHaveClass(/jp-mod-dirty/);
    await page.menu.clickMenuItem('File>Close All Tabs');
    await expect(page.activity.getTabLocator(name)).toHaveCount(0);

    await renameItem({ page, name: 'README.md', newName: name });
    // the file browser selects the new name once the rename is done
    await expect(page.locator('.jp-DirListing-item.jp-mod-selected')).toContainText(
      name,
    );
    await page.filebrowser.open(name);
    await expectEditorText(page, name, original);
    await expect.poll(() => listedNames(page)).toEqual([...rootNames, name].sort());
  });

  test('Renaming a server directory to the name of a stored directory is refused', async ({
    page,
  }) => {
    const name = 'more-requirements.txt';

    await createNewDirectory({ page, name: 'notes' });
    await openDirectory({ page, name: 'notes' });
    await uploadFiles(page, [textFile(name)]);
    await expect.poll(() => listedNames(page)).toEqual([name]);
    await page.filebrowser.openHomeDirectory();

    await renameItem({ page, name: 'data', newName: 'notes' });
    const dialog = page.locator('.jp-Dialog');
    await expect(dialog).toContainText('File already exists: notes');
    await dialog.getByRole('button', { name: 'Close' }).click();

    await openDirectory({ page, name: 'notes' });
    await expect.poll(() => listedNames(page)).toEqual([name]);
    await page.filebrowser.open(name);
    await expectEditorText(page, name, `content of ${name}`);
  });

  test('Overwriting a server file with a server directory keeps the server items', async ({
    page,
  }) => {
    const rootNames = await listedNames(page);
    await openDirectory({ page, name: 'data' });
    await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
    const dataNames = await listedNames(page);
    await page.filebrowser.openHomeDirectory();

    await renameItem({ page, name: 'data', newName: 'README.md' });
    const dialog = page.locator('.jp-Dialog');
    await expect(dialog).toContainText('"README.md" already exists, overwrite?');
    await dialog.getByRole('button', { name: 'Overwrite Existing File' }).click();
    await expect(page.locator('.jp-DirListing-item.jp-mod-selected')).toContainText(
      'README.md',
    );
    await expect.poll(() => listedNames(page)).toEqual(rootNames);

    await openDirectory({ page, name: 'README.md' });
    await expect.poll(() => listedNames(page)).toEqual(dataNames);
  });

  test('Copying a server item stores the copy in the browser storage', async ({
    page,
  }) => {
    const fileCopy = 'README (copy).md';
    const directoryCopy = 'data (copy)';
    const original = await serverText(page, 'README.md');
    const rootNames = await listedNames(page);

    await openDirectory({ page, name: 'data' });
    await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
    const dataNames = await listedNames(page);
    await page.filebrowser.openHomeDirectory();

    await duplicateItem({ page, name: 'README.md' });
    await expect(fileBrowserItem({ page, name: fileCopy })).toBeVisible();
    // "Duplicate" skips the directories
    await copyAndPasteItem({ page, name: 'data' });
    await expect
      .poll(() => listedNames(page))
      .toEqual([...rootNames, fileCopy, directoryCopy].sort());

    // `page.filebrowser.open` does not escape the name in its regular expression
    await fileBrowserItem({ page, name: fileCopy }).dblclick();
    await expectEditorText(page, fileCopy, original);

    await openDirectory({ page, name: directoryCopy });
    await expect.poll(() => listedNames(page)).toEqual(dataNames);
    await page.filebrowser.openHomeDirectory();

    // unlike the server items, the copies can be deleted
    await deleteItem({ page, name: fileCopy });
    await expect(fileBrowserItem({ page, name: fileCopy })).toHaveCount(0);
    await deleteItem({ page, name: directoryCopy });
    await expect.poll(() => listedNames(page)).toEqual(rootNames);
  });

  test('The server version of a file is its first checkpoint', async ({ page }) => {
    const name = 'README.md';
    const original = await serverText(page, name);
    const tab = page.activity.getTabLocator(name);
    const dialog = page.locator('.jp-Dialog');
    const revert = async (): Promise<void> => {
      await page.menu.clickMenuItem('File>Revert Markdown File to Checkpoint…');
      await dialog.getByRole('button', { name: 'Revert' }).click();
    };

    await page.filebrowser.open(name);
    await expectEditorText(page, name, original);

    await editor(page, name).fill('changed');
    await expect(tab).toHaveClass(/jp-mod-dirty/);
    await revert();
    await expectEditorText(page, name, original);
    await expect(dialog).toHaveCount(0);

    // unlike "Save", "Save All" does not create a checkpoint
    await editor(page, name).fill('changed');
    await expect(tab).toHaveClass(/jp-mod-dirty/);
    await page.menu.clickMenuItem('File>Save All');
    await expect(tab).not.toHaveClass(/jp-mod-dirty/);
    await revert();
    await expectEditorText(page, name, original);
    await expect(dialog).toHaveCount(0);
  });

  test('The server version of a file stays a checkpoint after a save', async ({
    page,
  }) => {
    const name = 'README.md';
    const original = await serverText(page, name);
    const tab = page.activity.getTabLocator(name);
    const dialog = page.locator('.jp-Dialog');

    await page.filebrowser.open(name);
    await expectEditorText(page, name, original);
    await editor(page, name).fill('changed');
    await expect(tab).toHaveClass(/jp-mod-dirty/);
    await page.menu.clickMenuItem('File>Save Markdown File');
    await expect(tab).not.toHaveClass(/jp-mod-dirty/);

    // the dialog lists the checkpoints from the newest to the oldest
    await page.menu.clickMenuItem('File>Revert Markdown File to Checkpoint…');
    const checkpoints = dialog.getByRole('combobox');
    await expect(checkpoints.getByRole('option')).toHaveCount(2);
    await checkpoints.selectOption({ index: 1 });
    await dialog.getByRole('button', { name: 'Ok' }).click();
    await dialog.getByRole('button', { name: 'Revert' }).click();
    await expectEditorText(page, name, original);
  });

  test.describe('Requests to the server', () => {
    // Without the service worker, the page makes all the requests of the drive.
    test.use({ serviceWorkers: 'block' });

    test('Using a directory of the browser storage makes no request to the server', async ({
      page,
    }) => {
      const indexes: string[] = [];
      page.on('request', (request) => {
        const [, index] = request.url().split('/api/contents/');
        if (index) {
          indexes.push(index);
        }
      });

      await createNewDirectory({ page, name: 'local' });
      await openDirectory({ page, name: 'local' });
      await expect.poll(() => listedNames(page)).toEqual([]);

      await uploadFiles(page, ['a.txt', 'b.txt'].map(textFile));
      await expect.poll(() => listedNames(page)).toEqual(['a.txt', 'b.txt']);
      await page.filebrowser.open('a.txt');
      await expectEditorText(page, 'a.txt', 'content of a.txt');
      await renameItem({ page, name: 'b.txt', newName: 'c.txt' });
      await expect.poll(() => listedNames(page)).toEqual(['a.txt', 'c.txt']);
      await page.filebrowser.openHomeDirectory();

      // the server is asked for the index of a server directory
      await openDirectory({ page, name: 'data' });
      await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
      expect(indexes).toEqual(['data/all.json']);
    });
  });

  test.describe('Browser storage of an older version', () => {
    test.use({
      storageState: async ({ baseURL }, use) => {
        await use(legacyStorageState(baseURL!));
      },
    });

    test('Files stored by an older version in a server directory are listed', async ({
      page,
    }) => {
      await openDirectory({ page, name: 'data' });
      await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
      await expect(fileBrowserItem({ page, name: 'legacy.txt' })).toBeVisible();

      await page.filebrowser.open('legacy.txt');
      await expectEditorText(page, 'legacy.txt', 'legacy');
    });
  });
});

test.describe('Layered Drive Tests with a file in the URL', () => {
  // The document and the file browser then ask for the same server directory
  // at the same time.
  test('A server file opened from the URL shows in the file browser', async ({
    page,
  }) => {
    await page.goto('lab/index.html?path=data/iris.csv');

    await expect(page.activity.getTabLocator('iris.csv')).toBeVisible();
    await expect(fileBrowserItem({ page, name: 'iris.csv' })).toBeVisible();
  });
});
