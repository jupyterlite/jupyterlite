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
 * Styles for the printed page, added to those of the application.
 */
const STYLE = `
* {
  print-color-adjust: exact;
}
pre.jp-InputArea-editor {
  margin: 0;
  padding: var(--jp-code-padding);
  font: var(--jp-code-font-size) / var(--jp-code-line-height) var(--jp-code-font-family);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}`;

/**
 * Print a notebook in the browser, as a static page of its cells.
 */
export async function printNotebook(
  panel: NotebookPanel,
  languages: IEditorLanguageRegistry,
): Promise<void> {
  const html = toPage(panel.title.label, await renderCells(panel, languages));
  // `Printing` prints what it fetches, so answer its request with the page.
  const settings = ServerConnection.makeSettings({
    fetch: async () => new Response(html),
  });
  await Printing.printURL(settings.baseUrl, settings);
}

/**
 * Render the cells of a notebook to static markup, structured like the `lab`
 * template of nbconvert so that the print styles of JupyterLab apply.
 */
async function renderCells(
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

  // Off screen and a page wide, as outputs may size themselves only once.
  const host = add(document.body, 'jp-Notebook');
  host.style.cssText = 'position: absolute; left: -9999px; width: 7.25in';

  try {
    for (const cell of panel.context.model.cells) {
      const source = cell.sharedModel.getSource();
      const root = add(host, 'jp-Cell');
      const input = add(
        add(root, 'jp-Cell-inputWrapper'),
        'jp-InputArea jp-Cell-inputArea',
      );
      const prompt = add(input, 'jp-InputPrompt');

      if (isCodeCellModel(cell)) {
        prompt.textContent = `In [${cell.executionCount ?? ' '}]:`;
        // Highlight statically: an editor only holds the lines near the viewport.
        const code = add(input, 'jp-InputArea-editor', 'pre');
        pending.push(
          languages.highlight(source, languages.findBest(cell.mimeType), code),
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
          const child = add(outputs, 'jp-OutputArea-child');
          const label = add(child, 'jp-OutputPrompt jp-OutputArea-prompt');
          if (output.executionCount) {
            child.classList.add('jp-OutputArea-executeResult');
            label.textContent = `Out[${output.executionCount}]:`;
          }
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
      } else if ((cell.getMetadata('raw_mimetype') || 'text/html') === 'text/html') {
        // Like nbconvert, keep only the raw cells meant for HTML.
        render(input, 'text/html', new MimeModel({ data: { 'text/html': source } }));
      }
    }

    await Promise.all(pending);
    // Renderers do not wait for math to be typeset.
    await rendermime.latexTypesetter?.typeset(host);

    freeze(host);
    return host.innerHTML;
  } finally {
    renderers.forEach((renderer) => renderer.dispose());
    host.remove();
  }
}

/**
 * Write the state that markup does not carry into it: drawings and form values.
 */
function freeze(host: HTMLElement): void {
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
}

/**
 * Wrap markup in a page with the styles of the application, in the light theme.
 */
function toPage(title: string, body: string): string {
  const themes = URLExt.join(
    PageConfig.getBaseUrl(),
    PageConfig.getOption('themesUrl'),
  );
  const light = URLExt.join(themes, '@jupyterlab/theme-light-extension/index.css');
  const styles = Array.from(document.styleSheets)
    .filter((sheet) => !sheet.href?.startsWith(themes))
    .map((sheet) => {
      if (sheet.href) {
        return `<link rel="stylesheet" href="${sheet.href}">`;
      }
      const css = Array.from(sheet.cssRules, (rule) => rule.cssText);
      return `<style>${css.join('')}</style>`;
    });
  const heading = document.createElement('title');
  heading.textContent = title;

  return `<!DOCTYPE html>
<html>
<head>
${heading.outerHTML}
${styles.join('')}
<link rel="stylesheet" href="${light}">
<style>${STYLE}</style>
</head>
<body class="jp-Notebook jp-ThemedContainer" data-jp-theme-light="true">
${body}
</body>
</html>`;
}
