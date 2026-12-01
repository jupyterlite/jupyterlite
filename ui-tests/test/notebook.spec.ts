// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { expect, test } from '@jupyterlab/galata';

import { notebooksWaitForApplication, treeWaitForApplication } from './utils';

test.describe('Notebook Tests', () => {
  test.use({
    waitForApplication: treeWaitForApplication,
  });

  test.beforeEach(async ({ page }) => {
    await page.goto('tree/index.html');
    // create a new directory for now to avoid showing the default content
    const name = 'notebook';
    await page.menu.clickMenuItem('New>New Folder');
    await page.fill('.jp-DirListing-editor', name);
    await page.press('.jp-DirListing-editor', 'Enter');
    // Galata's `openDirectory` waits for the "File Browser Section" region, which
    // the tree page does not have: its tab panel sets the role to "tabpanel".
    await page.dblclick(`.jp-DirListing-content >> text="${name}"`);
  });

  test('Tree Screen', async ({ page }) => {
    const imageName = 'tree.png';
    expect(await page.screenshot()).toMatchSnapshot(imageName.toLowerCase());
  });

  test('Toggle Dark theme', async ({ page }) => {
    await page.theme.setDarkTheme();
    const imageName = 'dark-theme.png';
    expect(await page.screenshot()).toMatchSnapshot(imageName.toLowerCase());
  });

  test('Toggle Light theme', async ({ page }) => {
    await page.theme.setDarkTheme();
    await page.theme.setLightTheme();

    expect(await page.theme.getTheme()).toEqual('JupyterLab Light');
  });
});

test.describe('Notebook file opener', () => {
  test.use({
    waitForApplication: treeWaitForApplication,
  });

  const files = [
    {
      name: 'intro.ipynb',
      factory: 'JSON',
      imageName: 'notebook-as-json.png',
    },
    {
      directory: 'data',
      name: 'matplotlib.png',
      factory: 'Image',
      imageName: 'imageviewer.png',
    },
    {
      directory: 'data',
      name: 'iris.csv',
      factory: 'CSV Viewer',
      imageName: 'csvviewer.png',
    },
  ];

  files.forEach((file) => {
    const { name, directory, factory, imageName } = file;
    test(`Open ${name} with the ${factory} factory`, async ({ page }) => {
      await page.goto('tree/index.html');

      if (directory) {
        // double-click, because Galata's `openDirectory` fails in the tree page
        await page.dblclick(`.jp-DirListing-content >> text="${directory}"`);
      }

      const contextMenu = await page.menu.openContextMenuLocator(
        `.jp-DirListing-content >> text="${name}"`,
      );
      if (!contextMenu) {
        throw new Error('Could not open the context menu');
      }
      await page.click('text=Open With');

      // Open the document
      const [documentTab] = await Promise.all([
        page.waitForEvent('popup'),
        page.click(`.lm-Menu-itemLabel >> text=${factory}`),
      ]);

      await documentTab.waitForLoadState('domcontentloaded');

      const checkpointLocator = '.jp-NotebookCheckpoint';
      // wait for the checkpoint indicator to be displayed
      await documentTab.waitForSelector(checkpointLocator);

      // set the amount of seconds manually since it might display something different at each run
      await documentTab
        .locator(checkpointLocator)
        .evaluate((element) => (element.innerHTML = 'Last Checkpoint: 3 seconds ago'));

      expect(await documentTab.screenshot()).toMatchSnapshot(imageName.toLowerCase());

      await documentTab.close();
    });
  });
});

test.describe('Notebooks without a kernel', () => {
  test.use({
    waitForApplication: treeWaitForApplication,
  });

  const KERNEL_NAME = 'Switch kernel';

  test('Open a notebook without a kernel from the file browser', async ({ page }) => {
    await page.goto('tree/index.html');

    await page
      .locator('.jp-DirListing-itemText', { hasText: 'empty.ipynb' })
      .click({ button: 'right' });
    await page.getByText('Open With', { exact: true }).hover();
    const [notebook] = await Promise.all([
      page.waitForEvent('popup'),
      page.getByRole('menuitem', { name: 'Notebook (no kernel)' }).click(),
    ]);

    await expect(notebook.getByTitle(KERNEL_NAME)).toHaveText('No Kernel');
    expect(new URL(notebook.url()).searchParams.get('kernel')).toBe('none');

    // A reload still opens the notebook without a kernel
    await notebook.reload();
    await expect(notebook.getByTitle(KERNEL_NAME)).toHaveText('No Kernel');

    // Starting a kernel drops the parameter
    await notebook.getByTitle(KERNEL_NAME).click();
    const dialog = notebook.locator('.jp-Dialog');
    await dialog.locator('select').selectOption({ label: 'JavaScript (Web Worker)' });
    await dialog.locator('.jp-Dialog-button.jp-mod-accept').click();
    await expect(notebook.getByTitle(KERNEL_NAME)).toHaveText(
      'JavaScript (Web Worker)',
    );
    await expect
      .poll(() => new URL(notebook.url()).searchParams.get('kernel'))
      .toBeNull();
    expect(new URL(notebook.url()).searchParams.get('path')).toBe('empty.ipynb');

    await notebook.close();
  });
});

test.describe('Notebook favicons', () => {
  test.use({
    waitForApplication: notebooksWaitForApplication,
  });

  // this test can sometimes take longer to run as it uses the Pyodide kernel
  // TODO: remove
  test.setTimeout(120000);

  // TODO: rewrite with page.notebook when fixed upstream in Galata
  // and usable in Jupyter Notebook without active tabs
  // https://github.com/jupyterlab/jupyterlab/issues/11763
  test('Busy favicon when executing a cell', async ({ page }) => {
    await page.goto('notebooks/index.html?path=empty.ipynb');

    const getFavicon = async () => {
      return page.locator('link[rel="icon"]').first().getAttribute('href');
    };

    // wait for the kernel to be ready
    await page.hover('.jp-Notebook-ExecutionIndicator');
    await page.getByText('Kernel Status: Idle').waitFor();

    const favicon = await getFavicon();

    // execute a cell that takes 5 seconds to complete
    await page.getByRole('textbox').fill('import asyncio\nawait asyncio.sleep(5)');
    await page.keyboard.press('Control+Enter');

    const busyFavicon = await getFavicon();

    expect(busyFavicon).not.toEqual(favicon);
    expect(busyFavicon).toContain('busy');

    // wait for execution to complete
    await page.locator('.jp-InputArea-prompt >> text="[1]:"').first().waitFor();

    const finalFavicon = await getFavicon();
    expect(finalFavicon).toEqual(favicon);
  });
});

test.describe('Switch between Notebook and JupyterLab', () => {
  const NOTEBOOK = 'empty.ipynb';

  test.use({
    waitForApplication: async function ({ baseURL }, use, testInfo) {
      const waitIsReady = async (page): Promise<void> => {
        await Promise.race([
          page.locator('.jp-NotebookPanel').waitFor(),
          page.locator('.jp-Launcher').waitFor(),
        ]);
      };
      await use(waitIsReady);
    },
  });

  test('Open the notebook file browser', async ({ page }) => {
    await page.goto('lab/index.html');

    const [treePage] = await Promise.all([
      page.waitForEvent('popup'),
      page.menu.clickMenuItem('View>Launch Jupyter Notebook File Browser'),
    ]);

    await treePage.waitForSelector('#filebrowser');

    expect(treePage.url()).toContain('tree');
  });

  test('Open a notebook with JupyterLab', async ({ page }) => {
    await page.goto(`notebooks/index.html?path=${NOTEBOOK}`);

    const [labPage] = await Promise.all([
      page.waitForEvent('popup'),
      page.locator('.jp-ToolbarButtonComponent >> text=JupyterLab').first().click(),
    ]);

    await labPage.waitForSelector('.jp-NotebookPanel');

    expect(labPage.url()).toContain('lab');
  });

  test('Open a notebook with Notebook', async ({ page }) => {
    await page.goto(`lab/index.html?path=${NOTEBOOK}`);

    const [notebookPage] = await Promise.all([
      page.waitForEvent('popup'),
      page.locator('.jp-ToolbarButtonComponent >> text=Notebook').first().click(),
    ]);

    await notebookPage.waitForSelector('.jp-NotebookPanel');

    expect(notebookPage.url()).toContain('notebooks');
  });

  test('Open a notebook with query parameter does not reopen the notebook another time', async ({
    page,
  }) => {
    await page.goto('lab/index.html');

    await page.notebook.open(NOTEBOOK);
    await page.notebook.runCellByCell();
    await page.notebook.save();

    await page.goto(`lab/index.html?path=${NOTEBOOK}`);

    const notebooks = page.locator('.jp-NotebookPanel');

    await expect(notebooks).toHaveCount(1);
  });
});
