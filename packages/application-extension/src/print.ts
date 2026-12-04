// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { Printing } from '@jupyterlab/apputils';

import { AttachmentsResolver } from '@jupyterlab/attachments';

import { isCodeCellModel, isMarkdownCellModel } from '@jupyterlab/cells';

import type { IEditorLanguageRegistry } from '@jupyterlab/codemirror';

import { PageConfig, URLExt } from '@jupyterlab/coreutils';

import type { NotebookPanel } from '@jupyterlab/notebook';

import type { IRenderMime } from '@jupyterlab/rendermime';
import { MimeModel } from '@jupyterlab/rendermime';

import { ServerConnection } from '@jupyterlab/services';

import { Widget } from '@lumino/widgets';

/**
 * Styles for the printed page, on top of the ones of the application.
 */
const STYLE = `
* {
  print-color-adjust: exact;
}
.jp-InputArea-editor > pre {
  margin: 0;
  padding: var(--jp-code-padding);
  font: var(--jp-code-font-size) / var(--jp-code-line-height) var(--jp-code-font-family);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}`;

/**
 * Print a notebook without a server.
 *
 * The notebook is rendered off screen with its own renderers, so that outputs
 * look like they do in the notebook, then printed as a static HTML page.
 */
export async function printNotebook(
  panel: NotebookPanel,
  languages: IEditorLanguageRegistry,
): Promise<void> {
  const html = await toHTML(panel, languages);
  // `Printing` only prints what it fetches, so serve it the page.
  const settings = ServerConnection.makeSettings({
    fetch: async () => new Response(html),
  });
  await Printing.printURL(settings.baseUrl, settings);
}

/**
 * Render a notebook as a static HTML page, laid out like the `lab` template
 * of nbconvert so that the print styles of JupyterLab apply.
 */
async function toHTML(
  panel: NotebookPanel,
  languages: IEditorLanguageRegistry,
): Promise<string> {
  const { rendermime } = panel.content;
  const renderers: Widget[] = [];
  const pending: Promise<void>[] = [];

  const add = (parent: HTMLElement, className: string, tag = 'div') => {
    const node = parent.appendChild(document.createElement(tag));
    node.className = className;
    return node;
  };

  const render = (
    parent: HTMLElement,
    mimeType: string,
    model: IRenderMime.IMimeModel,
    registry = rendermime,
  ) => {
    const renderer = registry.createRenderer(mimeType);
    pending.push(renderer.renderModel(model).catch(console.error));
    Widget.attach(renderer, parent);
    renderers.push(renderer);
    return renderer;
  };

  // Lay out at the width of a page, since some outputs size themselves once.
  const host = add(document.body, 'jp-Notebook');
  host.style.cssText = 'position: absolute; left: -9999px; width: 7.25in';

  try {
    for (const cell of panel.context.model.cells) {
      const source = cell.sharedModel.getSource();
      const root = add(host, 'jp-Cell jp-Notebook-cell');
      const input = add(
        add(root, 'jp-Cell-inputWrapper'),
        'jp-InputArea jp-Cell-inputArea',
      );
      const prompt = add(input, 'jp-InputPrompt jp-InputArea-prompt');

      if (isCodeCellModel(cell)) {
        prompt.textContent = `In [${cell.executionCount ?? ' '}]:`;
        // An editor only holds the lines on screen, so highlight statically.
        const pre = add(add(input, 'jp-InputArea-editor'), '', 'pre');
        pending.push(
          languages.highlight(source, languages.findBest(cell.mimeType), pre),
        );
        const outputs = add(
          add(root, 'jp-Cell-outputWrapper'),
          'jp-OutputArea jp-Cell-outputArea',
        );
        for (let i = 0; i < cell.outputs.length; i++) {
          const output = cell.outputs.get(i);
          const mimeType = rendermime.preferredMimeType(
            output.data,
            output.trusted ? 'any' : 'ensure',
          );
          if (!mimeType) {
            continue;
          }
          const count = output.executionCount;
          const child = add(
            outputs,
            `jp-OutputArea-child ${count ? 'jp-OutputArea-executeResult' : ''}`,
          );
          add(child, 'jp-OutputPrompt jp-OutputArea-prompt').textContent = count
            ? `Out[${count}]:`
            : '';
          render(child, mimeType, output).addClass('jp-OutputArea-output');
        }
      } else if (isMarkdownCellModel(cell)) {
        const resolver = new AttachmentsResolver({
          parent: rendermime.resolver ?? undefined,
          model: cell.attachments,
        });
        render(
          input,
          'text/markdown',
          new MimeModel({ data: { 'text/markdown': source } }),
          rendermime.clone({ resolver }),
        ).addClass('jp-MarkdownOutput');
      } else if (['', 'text/html'].includes(cell.getMetadata('raw_mimetype') ?? '')) {
        // Like nbconvert, keep the raw cells meant for HTML.
        render(input, 'text/html', new MimeModel({ data: { 'text/html': source } }));
      }
    }

    await Promise.all(pending);
    // Renderers do not wait for math; typesetting once more does.
    await rendermime.latexTypesetter?.typeset(host);

    // Carry over what is not part of the markup: drawings and form values.
    for (const canvas of host.querySelectorAll('canvas')) {
      const image = new Image(canvas.clientWidth, canvas.clientHeight);
      image.src = canvas.toDataURL();
      canvas.replaceWith(image);
    }
    for (const field of host.querySelectorAll('input')) {
      field.setAttribute('value', field.value);
      field.toggleAttribute('checked', field.checked);
    }
    for (const field of host.querySelectorAll('textarea')) {
      field.textContent = field.value;
    }
    for (const option of host.querySelectorAll('option')) {
      option.toggleAttribute('selected', option.selected);
    }

    // Keep all the styles but the theme: paper is light.
    const themes = URLExt.join(
      PageConfig.getBaseUrl(),
      PageConfig.getOption('themesUrl'),
    );
    const styles = Array.from(document.styleSheets, (sheet) =>
      !sheet.href
        ? `<style>${Array.from(sheet.cssRules, (rule) => rule.cssText).join(
            '',
          )}</style>`
        : sheet.href.startsWith(themes)
        ? ''
        : `<link rel="stylesheet" href="${sheet.href}">`,
    );
    const theme = URLExt.join(themes, '@jupyterlab/theme-light-extension/index.css');
    const title = document.createElement('title');
    title.textContent = panel.title.label;

    return `<!DOCTYPE html>
<html>
<head>
${title.outerHTML}
${styles.join('')}
<link rel="stylesheet" href="${theme}">
<style>${STYLE}</style>
</head>
<body class="jp-Notebook jp-ThemedContainer" data-jp-theme-light="true">
${host.innerHTML}
</body>
</html>`;
  } finally {
    renderers.forEach((renderer) => renderer.dispose());
    host.remove();
  }
}
