// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { Buffer } from 'buffer';

import { expect, type IJupyterLabPageFixture } from '@jupyterlab/galata';

import type { Frame, Locator, Page } from '@playwright/test';

const dirListingItemTextSelector = (name: string) =>
  `span.jp-DirListing-itemText > span:text-is("${name}")`;

export type UploadFile = Readonly<{
  base64: string;
  mimeType: string;
  name: string;
  size: number;
}>;

export async function deleteItem({
  page,
  name,
}: {
  page: IJupyterLabPageFixture;
  name: string;
}): Promise<void> {
  const item = page.locator(dirListingItemTextSelector(name));
  await item.click({ button: 'right' });
  await page.click('[data-command="filebrowser:delete"]');
  const button = page.locator('.jp-mod-accept');
  await button.click();
}

/**
 * Run a command from the context menu of an item listed in the file browser
 */
async function runItemCommand({
  page,
  name,
  command,
}: {
  page: IJupyterLabPageFixture;
  name: string;
  command: string;
}): Promise<void> {
  const item = page.locator(dirListingItemTextSelector(name));
  await item.click({ button: 'right' });
  await page.click(`[data-command="${command}"]`);
}

/**
 * Rename an item listed in the file browser
 */
export async function renameItem({
  page,
  name,
  newName,
}: {
  page: IJupyterLabPageFixture;
  name: string;
  newName: string;
}): Promise<void> {
  await runItemCommand({ page, name, command: 'filebrowser:rename' });
  await page.fill('.jp-DirListing-editor', newName);
  await page.press('.jp-DirListing-editor', 'Enter');
}

/**
 * Duplicate a file listed in the file browser
 */
export async function duplicateItem({
  page,
  name,
}: {
  page: IJupyterLabPageFixture;
  name: string;
}): Promise<void> {
  await runItemCommand({ page, name, command: 'filebrowser:duplicate' });
}

/**
 * Copy an item listed in the file browser, and paste it in the same directory
 */
export async function copyAndPasteItem({
  page,
  name,
}: {
  page: IJupyterLabPageFixture;
  name: string;
}): Promise<void> {
  await runItemCommand({ page, name, command: 'filebrowser:copy' });
  await runItemCommand({ page, name, command: 'filebrowser:paste' });
}

export async function download({
  page,
  path,
}: {
  page: IJupyterLabPageFixture;
  path: string;
}): Promise<string> {
  const item = page.locator(dirListingItemTextSelector(path));
  await item.click({ button: 'right' });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('[data-command="filebrowser:download"]'),
  ]);

  // wait for download to complete
  return download.path();
}

export async function chooseFilesForUpload(
  page: IJupyterLabPageFixture,
  files: UploadFile[],
): Promise<void> {
  const uploadButton = page.locator('.jp-id-upload');
  await expect(uploadButton).toBeVisible();

  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    uploadButton.click(),
  ]);

  await fileChooser.setFiles(
    files.map((file) => ({
      buffer: Buffer.from(file.base64, 'base64'),
      mimeType: file.mimeType,
      name: file.name,
    })),
  );
}

export async function uploadFiles(
  page: IJupyterLabPageFixture,
  files: UploadFile[],
): Promise<void> {
  await chooseFilesForUpload(page, files);

  const progressBar = page.locator('.jp-Statusbar-ProgressBar-progress-bar');

  for (const file of files) {
    await expect
      .poll(async () => {
        const isListed = await page.filebrowser.isFileListedInBrowser(file.name);
        const isProgressHidden = !(await progressBar.isVisible().catch(() => false));

        return isListed && isProgressHidden;
      })
      .toBeTruthy();
  }
}

export async function createNewDirectory({
  page,
  name,
}: {
  page: IJupyterLabPageFixture;
  name: string;
}): Promise<void> {
  await page.click('[data-command="filebrowser:create-new-directory"]');
  await page.fill('.jp-DirListing-editor', name);
  await page.press('.jp-DirListing-editor', 'Enter');
  await page.filebrowser.refresh();
}

/**
 * Open a directory listed in the file browser
 *
 * Galata's `openDirectory` waits for a request to the server, and a directory
 * of the browser storage makes none.
 */
export async function openDirectory({
  page,
  name,
}: {
  page: IJupyterLabPageFixture;
  name: string;
}): Promise<void> {
  await page.locator(dirListingItemTextSelector(name)).dblclick();
  await page
    .getByRole('region', { name: 'File Browser Section' })
    .getByText(`/${name}/`)
    .waitFor();
}

/**
 * Confirm the "Clear Browser Data" dialog and wait for the page to reload
 *
 * The page reloads only once the selected data has been cleared, so waiting for
 * `networkidle` or for the launcher right after the click could resolve on the
 * old page, before the reload even started.
 */
export async function confirmClearBrowserData(
  page: IJupyterLabPageFixture,
): Promise<void> {
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Clear' }).click();
  await reloaded;
  await page.locator('.jp-Launcher').waitFor();
}

/**
 * Custom waitForApplication for the notebook file browser page
 */
export async function treeWaitForApplication({ baseURL }, use, testInfo) {
  const waitIsReady = async (page): Promise<void> => {
    await page.waitForSelector('#filebrowser');
  };
  await use(waitIsReady);
}

/**
 * Custom waitForApplication for the notebooks  page
 */
export async function notebooksWaitForApplication({ baseURL }, use, testInfo) {
  const waitIsReady = async (page): Promise<void> => {
    await page.waitForSelector('.jp-NotebookPanel');
  };
  await use(waitIsReady);
}

/**
 * Wait for the fonts to be loaded and for the console prompt cell size to
 * settle, so screenshots of the REPL are stable
 */
export async function waitForConsoleToSettle(target: Page | Frame): Promise<void> {
  await target.evaluate(async () => {
    await document.fonts.ready;

    // hide the cursor as its fractional width renders differently from
    // one page load to another, making screenshots flaky
    const style = document.createElement('style');
    style.textContent = '.cm-cursorLayer { display: none !important; }';
    document.head.appendChild(style);
  });

  const prompt = target.locator('.jp-CodeConsole-promptCell');
  let previous = '';
  await expect
    .poll(
      async () => {
        const current = JSON.stringify(await prompt.boundingBox());
        const settled = current === previous;
        previous = current;
        return settled;
      },
      { intervals: [250] },
    )
    .toBe(true);
}

/**
 * Locate the item with the given name in the file browser
 */
export function fileBrowserItem({
  page,
  name,
}: {
  page: IJupyterLabPageFixture;
  name: string;
}): Locator {
  return page.locator(dirListingItemTextSelector(name));
}

/**
 * Get the sorted names of the items listed in the file browser
 */
export async function listedNames(page: IJupyterLabPageFixture): Promise<string[]> {
  const names = await page
    .locator('span.jp-DirListing-itemText > span')
    .allTextContents();
  return names.sort();
}

/**
 * Check if a directory is listed in the file browser
 */
export async function isDirectoryListedInBrowser({
  page,
  name,
}: {
  page: IJupyterLabPageFixture;
  name: string;
}): Promise<boolean> {
  const item = page.locator(dirListingItemTextSelector(name));
  return item.isVisible();
}
