// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { Buffer } from 'buffer';

import { test } from '@jupyterlab/galata';

import type { IJupyterLabPageFixture } from '@jupyterlab/galata';

import { expect } from '@playwright/test';

import {
  deleteItem,
  isDirectoryListedInBrowser,
  notebooksWaitForApplication,
  uploadFiles,
} from './utils';

/**
 * Answer a stdin prompt and wait for its input widget to be removed
 *
 * JupyterLab keeps the stdin widget in the output area for a short while after
 * the reply has been echoed. Reading the cell outputs during that window is
 * racy, so wait for the widget to be gone before returning.
 */
async function answerStdin(
  page: IJupyterLabPageFixture,
  prompt: string,
  value: string,
): Promise<void> {
  const stdin = page.locator('.jp-Stdin', { hasText: prompt });
  await stdin.waitFor();
  await page.keyboard.insertText(value);
  await page.keyboard.press('Enter');
  await stdin.waitFor({ state: 'detached' });
}

test.describe('Kernels', () => {
  test('Basic code execution', async ({ page }) => {
    await page.goto('lab/index.html');
    const name = 'javascript.ipynb';
    await page.filebrowser.open(name);
    await page.notebook.run();
    await page.notebook.save();

    const output = await page.notebook.getCellTextOutput(2);
    expect(output).toBeTruthy();
  });

  // regression test for https://github.com/jupyterlite/jupyterlite/issues/1794
  test('Kernel uses a root-level custom drive', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    await page.route('jupyter-lite.json', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body['jupyter-config-data'].settingsOverrides = {
        ...body['jupyter-config-data'].settingsOverrides,
        '@jupyterlite/application-extension:site-drive': { enabled: true },
      };
      return route.fulfill({ response, body: JSON.stringify(body) });
    });
    await page.goto('lab/index.html');

    const defaultContent = 'default drive selected';
    await uploadFiles(page, [
      {
        base64: Buffer.from(defaultContent).toString('base64'),
        mimeType: 'text/plain',
        name: 'default-only.txt',
        size: Buffer.byteLength(defaultContent),
      },
    ]);

    await page.sidebar.openTab('jupyterlite-site');
    const browser = page.getByRole('region', { name: 'JupyterLite Site Drive' });
    await expect(
      browser.getByRole('listitem', { name: /^Name: jupyter-lite\.json/ }),
    ).toBeVisible();
    await expect(browser.getByRole('checkbox')).toHaveCount(0);
    await expect(
      browser.getByRole('listitem', { name: /^Name: overrides\.json/ }),
    ).toBeVisible();
    await expect(browser.getByRole('listitem', { name: /^Name: lab/ })).toBeVisible();
    const notebook = browser.getByRole('listitem', {
      name: /^Name: jupyter-lite\.ipynb/,
    });
    await expect(notebook).toBeVisible();
    await notebook.dblclick();

    await expect.poll(() => page.notebook.isOpen('jupyter-lite.ipynb')).toBeTruthy();
    const readonlyIndicator = page.getByText('notebook is read-only', {
      exact: true,
    });
    await expect(readonlyIndicator).toBeVisible();

    const cellIndex = await page.notebook.getCellCount();
    await page.notebook.addCell(
      'code',
      [
        'import json',
        'from pathlib import Path',
        '',
        'default_file = Path("default-only.txt")',
        'site_file = Path("jupyter-lite.json")',
        'print(',
        '    default_file.read_text()',
        '    if default_file.exists()',
        '    else json.loads(site_file.read_text())["jupyter-config-data"]["appName"]',
        ')',
      ].join('\n'),
    );
    await page.notebook.runCell(cellIndex);

    const output = (await page.notebook.getCellTextOutput(cellIndex))![0];
    expect(output.trim()).toBe('JupyterLite UI Tests');

    await browser.getByRole('listitem', { name: /^Name: lab/ }).dblclick();
    await expect(
      browser.getByRole('listitem', { name: /^Name: jupyter-lite\.json/ }),
    ).toBeVisible();
    const downloadUrl = await page.evaluate(async () => {
      const contents = (window as any).galata.app.serviceManager.contents;
      return contents.getDownloadUrl('JupyterLite:lab/jupyter-lite.json');
    });
    expect(new URL(downloadUrl).pathname).toBe('/lab/jupyter-lite.json');
  });

  test('Default kernel name', async ({ page }) => {
    // mock the default kernel name
    await page.route('jupyter-lite.json', async (route, request) => {
      const response = await page.request.fetch(route.request());
      const body = await response.json();
      body['jupyter-config-data'].defaultKernelName = 'javascript';
      return route.fulfill({
        response,
        body: JSON.stringify(body),
        headers: {
          ...response.headers(),
        },
      });
    });

    await page.goto('lab/index.html');
    await page.sidebar.close('left');

    const imageName = 'default-kernel-name.png';
    expect(await page.screenshot()).toMatchSnapshot(imageName.toLowerCase());
  });

  // check it is possible to open a notebook, shut down its kernel and open it again
  test('Kernel shutdown', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    // TODO: remove
    test.setTimeout(120000);

    await page.goto('lab/index.html');
    const name = await page.notebook.createNew();
    if (!name) {
      throw new Error('Notebook name is undefined');
    }

    await page.notebook.save();
    await page.notebook.close(true);

    // shut down the kernel
    await page.sidebar.openTab('jp-running-sessions');
    await page
      .locator(`.jp-RunningSessions-item.jp-TreeItem.jp-mod-kernel >> text="${name}"`)
      .first()
      .waitFor();
    await page.locator('.jp-RunningSessions-item.jp-mod-kernel').first().hover();
    await page.getByTitle('Shut Down').first().click();

    // re-open the notebook
    await page.sidebar.openTab('filebrowser');
    await page.filebrowser.open(name);

    // try running cells
    await page.notebook.setCell(0, 'code', '2 + 2');
    await page.notebook.run();
    const output = await page.notebook.getCellTextOutput(0);

    expect(output).toBeTruthy();
    expect(output![0]).toBe('4');
  });

  // regression test for https://github.com/jupyterlite/jupyterlite/issues/1990
  test('Shut Down Kernel from the menu does not raise', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    // collect uncaught errors and unhandled promise rejections raised in the page
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto('lab/index.html');
    const name = await page.notebook.createNew();
    if (!name) {
      throw new Error('Notebook name is undefined');
    }

    // make sure the kernel is up and running before shutting it down
    await page.notebook.setCell(0, 'code', '1 + 1');
    await page.notebook.run();
    expect((await page.notebook.getCellTextOutput(0))![0]).toBe('2');

    // shut down the kernel via the menu command
    await page.menu.clickMenuItem('Kernel>Shut Down Kernel');

    // wait until the kernel is gone from the running sessions panel
    await page.sidebar.openTab('jp-running-sessions');
    await expect(page.locator('.jp-RunningSessions-item.jp-mod-kernel')).toHaveCount(0);

    // give any deferred error a chance to surface before asserting
    await page.waitForTimeout(500);

    expect(
      pageErrors.filter((message) => /Session .* not found/.test(message)),
    ).toEqual([]);

    // the kernel status indicator should not keep spinning once the kernel is gone
    await expect(page.locator('.jp-KernelStatus-spinner')).toHaveCount(0);

    // instead it shows the neutral "no kernel" icon, and neither the idle
    // checkmark nor the error cross (which would reserve a misleading state),
    // so the indicator never leaves an empty, icon-less gap
    await expect(page.locator('.jp-KernelStatus-none')).toBeVisible();
    await expect(page.locator('.jp-KernelStatus-success')).toHaveCount(0);
    await expect(page.locator('.jp-KernelStatus-error')).toHaveCount(0);
  });

  // regression test: the kernel status indicator must show the spinner while a
  // kernel is starting up, then the idle checkmark once it is ready.
  // https://github.com/jupyterlite/jupyterlite/issues/1990
  test('Kernel status indicator spins while a kernel is starting', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    await page.goto('lab/index.html');

    // open a notebook backed by the Pyodide kernel: it takes a while to start,
    // so the status indicator shows the loading spinner while it is starting up
    // (opening does not wait for the kernel to be ready)
    await page.notebook.open('stdin.ipynb');

    await expect(page.locator('.jp-KernelStatus-spinner')).toBeVisible({
      timeout: 30000,
    });

    // once the kernel is ready the spinner is replaced by the idle checkmark
    await expect(page.locator('.jp-KernelStatus-success')).toBeVisible({
      timeout: 90000,
    });
  });

  test('Multiple kernel restarts', async ({ page }) => {
    // Common selectors
    const kernelSelector = '.jp-RunningSessions-item.jp-mod-kernel';
    const notebookReady = '.jp-Notebook.jp-mod-commandMode';

    await page.goto('lab/index.html');

    const name = await page.notebook.createNew();
    if (!name) {
      throw new Error('Notebook name is undefined');
    }
    await page.notebook.save();

    // Run initial cell to verify kernel works
    await page.notebook.setCell(0, 'code', 'console.log("Initial run")');
    await page.notebook.run();
    let output = await page.notebook.getCellTextOutput(0);
    expect(output).toBeTruthy();
    expect(output![0].trim()).toBe('Initial run');

    // Verify only one kernel is running
    await page.sidebar.openTab('jp-running-sessions');
    await page.locator(kernelSelector).first().waitFor();
    const initialKernels = await page.locator(kernelSelector).count();
    expect(initialKernels).toBe(1);

    // Perform multiple restarts
    for (let i = 0; i < 3; i++) {
      // Add a new cell for this iteration
      await page.notebook.addCell('code', `console.log("After restart ${i + 1}")`);

      // Restart the kernel and run all cells
      await page.menu.clickMenuItem('Kernel>Restart Kernel and Run All Cells…');
      await page.getByRole('button', { name: 'Confirm Kernel Restart' }).click();

      // Wait for kernel to be ready and cells to execute
      await page.waitForSelector(notebookReady);
      await page.waitForSelector(
        `.jp-Cell-outputArea >> text="After restart ${i + 1}"`,
      );

      // Get the output of the last cell
      const lastCellIndex = i + 1;
      output = await page.notebook.getCellTextOutput(lastCellIndex);
      expect(output).toBeTruthy();
      expect(output![0].trim()).toBe(`After restart ${i + 1}`);

      // Verify still only one kernel
      await page.sidebar.openTab('jp-running-sessions');
      const kernels = await page.locator(kernelSelector).count();
      expect(kernels).toBe(1);
    }

    // add and run a final cell
    await page.notebook.addCell('code', 'console.log("Final check")');
    await page.notebook.run();
    output = await page.notebook.getCellTextOutput(4);
    expect(output).toBeTruthy();
    expect(output![0].trim()).toBe('Final check');
  });

  test('Stdin using pyodide kernel', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    const notebook = 'stdin.ipynb';

    await page.goto('lab/index.html');
    await page.notebook.open(notebook);

    // Run a simple cell to check pyodide packages download and run.
    await page.notebook.runCell(0);
    let output = await page.notebook.getCellTextOutput(0);
    expect(output![0]).toEqual('3');

    // Run cell containing `input`.
    const cell1 = page.notebook.runCell(1); // Do not await yet.
    await answerStdin(page, 'Prompt:', 'My Name');
    await cell1; // await end of cell.

    output = await page.notebook.getCellTextOutput(1);
    expect(output![0]).toEqual('Prompt: My Name\n');

    // Check `input` value stored correctly.
    await page.notebook.runCell(2);
    output = await page.notebook.getCellTextOutput(2);
    expect(output![0]).toEqual("'My Name'");

    // Run cell containing `getpass`
    const cell3 = page.notebook.runCell(3); // Do not await yet.
    await answerStdin(page, 'Password:', 'hidden123');
    await cell3; // await end of cell.

    output = await page.notebook.getCellTextOutput(3);
    expect(output![0]).toEqual('Password: ········\n');

    // Check `getpass` value stored correctly.
    await page.notebook.runCell(4);
    output = await page.notebook.getCellTextOutput(4);
    expect(output![0]).toEqual("'hidden123'");

    // Check multiple `input` in the same cell.
    const cell5 = page.notebook.runCell(5); // Do not await yet.
    await answerStdin(page, 'n0:', 'abc');
    await answerStdin(page, 'n1:', 'xyz');
    await cell5; // await end of cell.

    await page.notebook.runCell(6);
    output = await page.notebook.getCellTextOutput(6);
    expect(output![0]).toEqual("('abc', 'xyz')");
  });

  // regression test: stdin requests from several kernels in the same browsing
  // context go through the same service worker, and each reply must only reach
  // the kernel that asked for it
  test('Stdin with two kernels waiting for input', async ({ page }) => {
    // this test uses two Pyodide kernels, which take a while to start
    test.setTimeout(180000);

    await page.goto('lab/index.html');

    // first notebook, waiting for input
    await page.notebook.open('stdin.ipynb');
    await page.notebook.runCell(0);
    let output = await page.notebook.getCellTextOutput(0);
    expect(output![0]).toEqual('3');
    await page.notebook.selectCells(1);
    await page.keyboard.press('Control+Enter');
    const firstPrompt = page.locator('.jp-Stdin', { hasText: 'Prompt:' });
    await firstPrompt.waitFor();

    // second notebook with its own kernel, also waiting for input
    const second = await page.notebook.createNew(undefined, { kernel: 'python' });
    expect(second).toBeTruthy();
    await page.notebook.setCell(0, 'code', 'answer = input("Second:")');
    await page.notebook.selectCells(0);
    await page.keyboard.press('Control+Enter');
    const secondPrompt = page.locator('.jp-Stdin', { hasText: 'Second:' });
    await secondPrompt.waitFor();

    // answer the second prompt: only the second kernel must receive it
    await secondPrompt.locator('input').click();
    await page.keyboard.insertText('two');
    await page.keyboard.press('Enter');
    await secondPrompt.waitFor({ state: 'detached' });
    await page.notebook.addCell('code', 'answer');
    await page.notebook.runCell(1);
    output = await page.notebook.getCellTextOutput(1);
    expect(output![0]).toEqual("'two'");

    // the first kernel must still be waiting, then answer its prompt
    await page.notebook.activate('stdin.ipynb');
    await expect(firstPrompt).toBeVisible();
    await firstPrompt.locator('input').click();
    await page.keyboard.insertText('one');
    await page.keyboard.press('Enter');
    await firstPrompt.waitFor({ state: 'detached' });
    await page.notebook.runCell(2);
    output = await page.notebook.getCellTextOutput(2);
    expect(output![0]).toEqual("'one'");
  });

  test('Restart Kernel and Run All Cells with error stops execution', async ({
    page,
  }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    const notebook = 'runall-error.ipynb';

    await page.goto('lab/index.html');
    await page.notebook.open(notebook);

    // Wait for the notebook to be ready
    await page.waitForSelector('.jp-Notebook.jp-mod-commandMode');

    // Execute "Restart Kernel and Run All Cells..."
    await page.menu.clickMenuItem('Kernel>Restart Kernel and Run All Cells…');
    await page.getByRole('button', { name: 'Confirm Kernel Restart' }).click();

    // Wait for the notebook to be in command mode after restart
    await page.waitForSelector('.jp-Notebook.jp-mod-commandMode');

    // Wait for the first few cells to execute successfully
    // Cell 0: foo = 1; foo - should have execution count [1] and output 1
    await page.locator('.jp-InputArea-prompt >> text="[1]:"').first().waitFor();
    let output = await page.notebook.getCellTextOutput(0);
    expect(output).toBeTruthy();
    expect(output![0]).toBe('1');

    // Cell 1: foo = 2; foo - should have execution count [2] and output 2
    await page.locator('.jp-InputArea-prompt >> text="[2]:"').first().waitFor();
    output = await page.notebook.getCellTextOutput(1);
    expect(output).toBeTruthy();
    expect(output![0]).toBe('2');

    // Cell 2: foo = 3; foo - should have execution count [3] and output 3
    await page.locator('.jp-InputArea-prompt >> text="[3]:"').first().waitFor();
    output = await page.notebook.getCellTextOutput(2);
    expect(output).toBeTruthy();
    expect(output![0]).toBe('3');

    // Cell 3: err - should have execution count [4] and error output
    await page.locator('.jp-InputArea-prompt >> text="[4]:"').first().waitFor();

    // Wait for the error to appear in the output
    await page
      .locator('.jp-OutputArea-output[data-mime-type="application/vnd.jupyter.stderr"]')
      .first()
      .waitFor();

    // Check that the error cell has an error output
    const errorOutput = await page
      .locator('.jp-OutputArea-output[data-mime-type="application/vnd.jupyter.stderr"]')
      .first()
      .textContent();
    expect(errorOutput).toContain('NameError');
    expect(errorOutput).toContain('err');

    // Verify that cells after the error (cells 4, 5, 6) do NOT have execution counts
    // They should still show empty execution count prompts [ ]:

    // Cell 4: foo = 4; foo - should NOT be executed (no execution count)
    const cell4Prompt = await page
      .locator('.jp-Cell')
      .nth(4)
      .locator('.jp-InputArea-prompt')
      .textContent();
    expect(cell4Prompt?.trim()).toBe('[ ]:');

    // Cell 5: foo = 5; foo - should NOT be executed (no execution count)
    const cell5Prompt = await page
      .locator('.jp-Cell')
      .nth(5)
      .locator('.jp-InputArea-prompt')
      .textContent();
    expect(cell5Prompt?.trim()).toBe('[ ]:');

    // Cell 6: foo - should NOT be executed (no execution count)
    const cell6Prompt = await page
      .locator('.jp-Cell')
      .nth(6)
      .locator('.jp-InputArea-prompt')
      .textContent();
    expect(cell6Prompt?.trim()).toBe('[ ]:');

    // Verify that cells 4, 5, 6 have no output
    const cell4Output = await page.notebook.getCellTextOutput(4);
    expect(cell4Output).toBeNull();

    const cell5Output = await page.notebook.getCellTextOutput(5);
    expect(cell5Output).toBeNull();

    const cell6Output = await page.notebook.getCellTextOutput(6);
    expect(cell6Output).toBeNull();

    // Verify the kernel status shows it's idle (not busy) after the error
    await page.locator('.jp-KernelStatus-success').waitFor();
  });

  test('Manual run after error works correctly', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    const notebook = 'runall-error.ipynb';

    await page.goto('lab/index.html');
    await page.notebook.open(notebook);

    // Execute "Restart Kernel and Run All Cells..." to trigger the error
    await page.menu.clickMenuItem('Kernel>Restart Kernel and Run All Cells…');
    await page.getByRole('button', { name: 'Confirm Kernel Restart' }).click();

    // Wait for the error to occur
    await page
      .locator('.jp-OutputArea-output[data-mime-type="application/vnd.jupyter.stderr"]')
      .first()
      .waitFor();

    // Now manually run cell 4 (foo = 4; foo) which should work since foo was set to 3 earlier
    await page.notebook.runCell(4);

    // Verify cell 4 now has execution count [5] and outputs 4
    await page.locator('.jp-InputArea-prompt >> text="[5]:"').first().waitFor();
    const output = await page.notebook.getCellTextOutput(4);
    expect(output).toBeTruthy();
    expect(output![0]).toBe('4');
  });

  // regression test for https://github.com/jupyterlite/jupyterlite/issues/2190
  test('Error clears the status of cells queued one by one', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    await page.goto('lab/index.html');
    await page.notebook.open('empty.ipynb');
    await page.notebook.setCell(0, 'code', 'from time import sleep\nsleep(5)\nerr');
    await page.notebook.addCell('code', '1 + 1');
    await page.notebook.addCell('code', '2 + 2');

    // Queue the cells while the first one is still running
    await page.notebook.selectCells(0);
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Shift+Enter');
    }
    const busyCells = page.locator('.jp-InputArea-prompt >> text="[*]:"');
    await expect(busyCells).toHaveCount(3);

    await page
      .locator('.jp-OutputArea-output[data-mime-type="application/vnd.jupyter.stderr"]')
      .waitFor();

    await expect(busyCells).toHaveCount(0);
    for (const i of [1, 2]) {
      await expect(
        page.locator('.jp-Cell').nth(i).locator('.jp-InputArea-prompt'),
      ).toHaveText('[ ]:');
      expect(await page.notebook.getCellTextOutput(i)).toBeNull();
    }
  });

  test('Interrupt stops execution of following cells', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    const notebook = 'runall-interrupt.ipynb';

    await page.goto('lab/index.html');
    await page.notebook.open(notebook);

    // Execute "Restart Kernel and Run All Cells..."
    await page.menu.clickMenuItem('Kernel>Restart Kernel and Run All Cells…');
    await page.getByRole('button', { name: 'Confirm Kernel Restart' }).click();

    // Wait for the execution of the first cell to complete
    await page.locator('.jp-InputArea-prompt >> text="[1]:"').waitFor();

    // Expect the remaining four cells to be scheduled for execution
    const busyCells = page.locator('.jp-InputArea-prompt >> text="[*]:"');
    await expect(busyCells).toHaveCount(4);

    // Interrupt the kernel while the second cell is executing
    await page.menu.clickMenuItem('Kernel>Interrupt Kernel');

    // Wait for the interruption error to show up
    const errorMessage = 'Kernel Interrupt: Interrupted';
    const interruptionError = page.locator(
      '.jp-OutputArea-output[data-mime-type="application/vnd.jupyter.stderr"]',
    );
    await interruptionError.waitFor();

    // Expect text explaining the error
    await expect(interruptionError).toHaveText(errorMessage);

    // Expect the second cell to have produced an output
    const output = await page.notebook.getCellTextOutput(1);
    expect(output![0]).toBe('2');

    // Expect the error to show up on the third cell
    const error = await page.notebook.getCellTextOutput(2);
    expect(error![0]).toBe(errorMessage);

    // Expect all remaining cells to have cleared execution status
    const idleCells = page.locator('.jp-InputArea-prompt >> text="[ ]:"');
    await expect(idleCells).toHaveCount(3);

    // Expect the remaining cells to not have any output
    for (const i of [3, 4]) {
      const cancelledCellOutput = await page.notebook.getCellTextOutput(i);
      expect(cancelledCellOutput).toBeNull();
    }
  });

  test('Interrupt stops execution of restarted kernel', async ({ page }) => {
    // this test can sometimes take longer to run as it uses the Pyodide kernel
    test.setTimeout(120000);

    const notebook = 'runall-interrupt.ipynb';

    await page.goto('lab/index.html');
    await page.notebook.open(notebook);

    // Execute "Restart Kernel and Run All Cells..."
    await page.menu.clickMenuItem('Kernel>Restart Kernel and Run All Cells…');
    await page.getByRole('button', { name: 'Confirm Kernel Restart' }).click();

    // Interrupt the kernel before the first cell executed
    await page.menu.clickMenuItem('Kernel>Interrupt Kernel');

    // Wait for the interruption error to show up
    const errorMessage = 'Kernel Interrupt: Interrupted';
    const interruptionError = page.locator(
      '.jp-OutputArea-output[data-mime-type="application/vnd.jupyter.stderr"]',
    );
    await interruptionError.waitFor();

    // Expect text explaining the error
    await expect(interruptionError).toHaveText(errorMessage);

    // Expect all cells to have cleared execution status
    const idleCells = page.locator('.jp-InputArea-prompt >> text="[ ]:"');
    await expect(idleCells).toHaveCount(5);
  });

  test('Recreate a directory in the kernel after deletion in the file browser', async ({
    page,
  }) => {
    test.setTimeout(120000);

    await page.goto('lab/index.html');
    await page.notebook.open('empty.ipynb');

    const dirName = 'test_dir';

    // Create a directory via Python
    await page.notebook.setCell(
      0,
      'code',
      `import os\nos.mkdir("${dirName}")\nprint("created")`,
    );
    await page.notebook.run();
    let output = await page.notebook.getCellTextOutput(0);
    expect(output?.[0]?.trim()).toBe('created');

    // Delete the directory in the file browser UI
    await page.filebrowser.refresh();
    await deleteItem({ page, name: dirName });
    await page.filebrowser.refresh();
    expect(await isDirectoryListedInBrowser({ page, name: dirName })).toBeFalsy();

    // Recreate the directory via Python (should succeed without EEXIST)
    await page.notebook.addCell('code', `os.mkdir("${dirName}")\nprint("recreated")`);
    await page.notebook.runCell(1);
    output = await page.notebook.getCellTextOutput(1);
    expect(output?.[0]?.trim()).toBe('recreated');
  });

  test('Connect a console to a kernel started without a session', async ({ page }) => {
    await page.goto('lab/index.html');

    // Start a kernel without a session and define a variable in it, like an
    // extension using the kernels API would do
    const kernelId = await page.evaluate(async () => {
      const kernel = await window.galata.app.serviceManager.kernels.startNew({
        name: 'javascript',
      });
      await kernel.requestExecute({ code: 'var a = 42;' }).done;
      return kernel.id;
    });

    await page.click(
      '.jp-LauncherCard[title="JavaScript (Web Worker)"][data-category="Console"]',
    );
    await page.getByText('JavaScript (Web Worker) | Idle').waitFor();

    // Connect the console to the kernel started without a session
    await page.menu.clickMenuItem('Kernel>Change Kernel…');
    const dialog = page.locator('.jp-Dialog');
    await dialog
      .locator('select')
      .selectOption({ label: `javascript (${kernelId.split('-')[0]})` });
    await dialog.locator('.jp-Dialog-button.jp-mod-accept').click();
    await expect(dialog).toHaveCount(0);

    const consoleInput = page.locator(
      '.jp-CodeConsole-input .cm-content[contenteditable="true"]',
    );
    await consoleInput.fill('a');
    await consoleInput.press('Shift+Enter');

    await expect(
      page.locator('.jp-CodeConsole-content .jp-OutputArea-output'),
    ).toHaveText('42');

    // The previous kernel of the console was shut down
    await page.sidebar.openTab('jp-running-sessions');
    await expect(page.locator('.jp-RunningSessions-item.jp-mod-kernel')).toHaveCount(1);
  });

  // regression test for https://github.com/jupyterlite/jupyterlite/issues/663
  test('Launcher shows the kernels on a page that loads hidden', async ({ page }) => {
    // Playwright cannot put a page in the background: make the document report
    // itself as hidden before any application script runs
    await page.addInitScript(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => true,
      });
    });

    await page.goto('lab/index.html');

    const launcher = page.locator('.jp-Launcher');
    for (const category of ['Notebook', 'Console']) {
      for (const kernel of ['Python (Pyodide)', 'JavaScript (Web Worker)', 'p5.js']) {
        await expect(
          launcher.locator(
            `.jp-LauncherCard[data-category="${category}"][title="${kernel}"]`,
          ),
        ).toBeVisible();
      }
    }
  });
});

test.describe('Kernel status and logs', () => {
  test.use({
    waitForApplication: notebooksWaitForApplication,
  });

  test.setTimeout(120000);

  test('Clicking on kernel status indicator opens the log console', async ({
    page,
  }) => {
    await page.goto('notebooks/index.html?path=empty.ipynb');

    await page.waitForSelector('.jp-NotebookPanel');

    const logConsoleInitially = await page.locator('.jp-LogConsole').isVisible();
    expect(logConsoleInitially).toBe(false);

    await page.locator('.jp-KernelStatus').click();

    await page.waitForSelector('.jp-LogConsole');
    const logConsoleVisible = await page.locator('.jp-LogConsole').isVisible();
    expect(logConsoleVisible).toBe(true);
  });

  test('Kernel logs show expected messages after restart', async ({ page }) => {
    await page.goto('notebooks/index.html?path=empty.ipynb');
    await page.waitForSelector('.jp-NotebookPanel');

    await page.locator('.jp-KernelStatus').click();
    await page.waitForSelector('.jp-LogConsole');

    // Resize the log console to take half of the vertical space
    const handle = page.locator('.lm-SplitPanel-handle:visible');
    await handle.waitFor({ state: 'visible' });

    const viewportSize = page.viewportSize();
    if (!viewportSize) {
      throw new Error('Viewport size is null');
    }

    const handleBox = await handle.boundingBox();
    if (!handleBox) {
      throw new Error('Could not get handle bounding box');
    }
    const targetY = viewportSize.height / 2;

    await page.mouse.move(
      handleBox.x + handleBox.width / 2,
      handleBox.y + handleBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2, targetY);
    await page.mouse.up();

    // Switch the log level to info to see the kernel logs
    await page.locator('[aria-label="Log level"]').selectOption('info');

    // Restart the kernel
    await page.menu.clickMenuItem('Kernel>Restart Kernel and Run All Cells…');
    await page.getByRole('button', { name: 'Confirm Kernel Restart' }).click();

    // Wait for the indicator to show the green checkmark
    await page.waitForSelector('.jp-KernelStatus-success');

    // Check the Pyodide kernel logs are visible
    await expect(page.getByText('Loaded micropip')).toBeVisible();
  });

  test('Kernel shows error state with invalid package configuration', async ({
    page,
  }) => {
    // Mock jupyter-lite.json with invalid package configuration to put the kernel in error state
    await page.route('jupyter-lite.json', async (route, request) => {
      const response = await page.request.fetch(route.request());
      const body = await response.json();
      body['jupyter-config-data'].litePluginSettings = {
        '@jupyterlite/pyodide-kernel-extension:kernel': {
          loadPyodideOptions: {
            packages: ['unknownpackagetoload'],
          },
        },
      };
      return route.fulfill({
        response,
        body: JSON.stringify(body),
        headers: {
          ...response.headers(),
        },
      });
    });

    await page.goto('notebooks/index.html?path=empty.ipynb');
    await page.waitForSelector('.jp-NotebookPanel');

    await page.locator('.jp-KernelStatus').click();
    await page.waitForSelector('.jp-LogConsole');
    await page.waitForSelector('.jp-KernelStatus-error');

    await expect(page.getByText('unknownpackagetoload')).toBeVisible();
  });
});
