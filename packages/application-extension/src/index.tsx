// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import type { JupyterFrontEndPlugin } from '@jupyterlab/application';
import { ILabShell, IRouter, JupyterFrontEnd } from '@jupyterlab/application';

import {
  Clipboard,
  Dialog,
  ICommandPalette,
  Printing,
  showDialog,
} from '@jupyterlab/apputils';

import { IEditorLanguageRegistry } from '@jupyterlab/codemirror';

import { PageConfig, URLExt } from '@jupyterlab/coreutils';

import { IDocumentManager } from '@jupyterlab/docmanager';

import { IDefaultFileBrowser, IFileBrowserFactory } from '@jupyterlab/filebrowser';

import {
  DocumentConnectionManager,
  ILSPDocumentConnectionManager,
  IWidgetLSPAdapterTracker,
  LanguageServerManager,
} from '@jupyterlab/lsp';

import { IMainMenu } from '@jupyterlab/mainmenu';

import type { NotebookPanel } from '@jupyterlab/notebook';

import type { Contents, Setting, Workspace } from '@jupyterlab/services';
import {
  IDefaultDrive,
  ISettingManager,
  IWorkspaceManager,
} from '@jupyterlab/services';

import { ISettingRegistry } from '@jupyterlab/settingregistry';

import { ITranslator } from '@jupyterlab/translation';

import { clearIcon, downloadIcon, jsonIcon, linkIcon } from '@jupyterlab/ui-components';

import { ILiteRouter, LiteRouter } from '@jupyterlite/application';

import {
  IServiceWorkerManager,
  LiteWorkspaceManager,
  ServiceWorkerManager,
} from '@jupyterlite/apputils';

import {
  BrowserStorageDrive,
  IKernelClient,
  Settings,
  SiteDrive,
} from '@jupyterlite/services';

import { liteIcon, liteWordmark } from '@jupyterlite/ui-components';

// Import deprecated packages for backward compatibility with federated extensions
import '@jupyterlite/contents';
import '@jupyterlite/kernel';
import '@jupyterlite/server';

import { filter } from '@lumino/algorithm';

import type { DockPanel } from '@lumino/widgets';
import { Widget } from '@lumino/widgets';

import React from 'react';

import { ClearDataDialog } from './clear-data-dialog';

/**
 * A version entry displayed in the About dialog, as configured via the
 * `versionInfo` option in `jupyter-config-data`.
 */
type TVersionEntry = { label: string; version: string };

/**
 * A regular expression to match path to notebooks, documents and consoles
 */
const URL_PATTERN = new RegExp('/(lab|tree|notebooks|edit|consoles)\\/?');

/**
 * The JupyterLab document manager plugin id.
 */
const JUPYTERLAB_DOCMANAGER_PLUGIN_ID = '@jupyterlab/docmanager-extension:plugin';

/**
 * The site drive plugin id.
 */
const SITE_DRIVE_PLUGIN_ID = '@jupyterlite/application-extension:site-drive';

/**
 * The command IDs used by the application extension.
 */
namespace CommandIDs {
  export const about = 'application:about';

  export const docmanagerDownload = 'docmanager:download';

  export const filebrowserDownload = 'filebrowser:download';

  export const copyShareableLink = 'filebrowser:share-main';

  export const clearBrowserData = 'application:clear-browser-data';
}

/**
 * The name of the translation bundle for internationalized strings.
 */

const I18N_BUNDLE = 'jupyterlite';

/**
 * A plugin adding an opt-in read-only view of JupyterLite configuration files.
 */
const siteDrive: JupyterFrontEndPlugin<void> = {
  id: SITE_DRIVE_PLUGIN_ID,
  description:
    'Provides an optional read-only view of JupyterLite configuration files.',
  autoStart: true,
  requires: [ISettingRegistry, ITranslator],
  optional: [IFileBrowserFactory, ILabShell],
  activate: async (
    app: JupyterFrontEnd,
    settingRegistry: ISettingRegistry,
    translator: ITranslator,
    factory: IFileBrowserFactory | null,
    labShell: ILabShell | null,
  ): Promise<void> => {
    const settings = await settingRegistry.load(SITE_DRIVE_PLUGIN_ID);
    if (settings.get('enabled').composite !== true) {
      return;
    }

    const { contents } = app.serviceManager;
    const drive = new SiteDrive({
      applicationUrl: new URL('.', window.location.href).href,
      rootUrl: PageConfig.getBaseUrl(),
    });
    contents.addDrive(drive);

    // Jupyter Notebook shows the file browsers of drives on the tree page only
    const isNotebookTree = PageConfig.getOption('notebookPage') === 'tree';
    if (!factory || (!labShell && !isNotebookTree)) {
      return;
    }

    const trans = translator.load(I18N_BUNDLE);
    const label = trans.__('JupyterLite Site Drive');
    const browser = factory.createFileBrowser('jupyterlite-site', {
      allowFileUploads: false,
      driveName: drive.name,
      state: null,
    });
    browser.allowFileUploads = false;
    browser.showFileCheckboxes = false;
    browser.node.setAttribute('role', 'region');
    browser.node.setAttribute('aria-label', label);
    browser.title.caption = label;
    browser.title.dataset = { ...browser.title.dataset, jpTabLabel: label };
    browser.title.icon = jsonIcon;

    // On the Notebook tree page, the drives plugin moves the browser to a tab
    app.shell.add(browser, 'left', { rank: 110, type: 'JupyterLite Site Drive' });
  },
};

/**
 * The custom URL router provider.
 *
 * Provides IRouter, plus the additional methods to transform `/path/`-based routes
 */
const liteRouter: JupyterFrontEndPlugin<ILiteRouter> = {
  id: '@jupyterlite/application-extension:lite-router',
  description: 'Provides the custom URL router for JupyterLite.',
  autoStart: true,
  provides: ILiteRouter,
  requires: [JupyterFrontEnd.IPaths],
  activate: (app: JupyterFrontEnd, paths: JupyterFrontEnd.IPaths) => {
    const { commands } = app;
    const { base } = paths.urls;
    const router = new LiteRouter({ base, commands });

    void app.started.then(() => {
      // Route the very first request on load.
      void router.route();

      // Route all pop state events.
      window.addEventListener('popstate', () => {
        void router.route();
      });
    });

    return router;
  },
};

/**
 * The default URL router provider.
 */
const router: JupyterFrontEndPlugin<IRouter> = {
  id: '@jupyterlite/application-extension:router',
  description: 'Provides the default URL router.',
  autoStart: true,
  provides: IRouter,
  requires: [ILiteRouter],
  activate: (app: JupyterFrontEnd, router: ILiteRouter) => {
    return router;
  },
};

/**
 * Add a command to show an About dialog.
 */
const about: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:about',
  description: 'Adds an About JupyterLite dialog command.',
  autoStart: true,
  requires: [ITranslator],
  optional: [ICommandPalette, IMainMenu],
  activate: (
    app: JupyterFrontEnd,
    translator: ITranslator,
    palette: ICommandPalette | null,
    menu: IMainMenu | null,
  ): void => {
    const { commands } = app;
    const trans = translator.load(I18N_BUNDLE);
    const category = trans.__('Help');

    // Parse configured version entries from PageConfig
    let versionEntries: TVersionEntry[] = [];
    try {
      const raw = PageConfig.getOption('versionInfo');
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, Partial<TVersionEntry>>;
        versionEntries = Object.values(parsed).filter(
          (e): e is TVersionEntry => !!e.label && !!e.version,
        );
      }
    } catch (e) {
      console.error('Failed to parse versionInfo from PageConfig', e);
    }

    commands.addCommand(CommandIDs.about, {
      label: trans.__('About %1', app.name),
      describedBy: {
        args: {
          type: 'object',
          properties: {},
        },
      },
      execute: () => {
        const versionNumber = trans.__('Version %1', app.version);

        const versionInfo = (
          <span className="jp-About-version-info">
            <span className="jp-About-version">{versionNumber}</span>
            {versionEntries.length > 0 && (
              <ul className="jp-About-versionList">
                {versionEntries.map((entry) => (
                  <li key={entry.label}>
                    {trans.__('%1 %2', entry.label, entry.version)}
                  </li>
                ))}
              </ul>
            )}
          </span>
        );
        const title = (
          <span className="jp-About-header">
            <div className="jp-About-header-info">
              <liteWordmark.react height="auto" width="196px" />
              {versionInfo}
            </div>
          </span>
        );

        // Create the body of the about dialog
        const jupyterliteURL = 'https://github.com/jupyterlite/jupyterlite';
        const contributorsURL =
          'https://github.com/jupyterlite/jupyterlite/graphs/contributors';
        const externalLinks = (
          <span className="jp-About-externalLinks">
            <a
              href={contributorsURL}
              target="_blank"
              rel="noopener noreferrer"
              className="jp-Button-flat"
            >
              {trans.__('CONTRIBUTOR LIST')}
            </a>
            <a
              href={jupyterliteURL}
              target="_blank"
              rel="noopener noreferrer"
              className="jp-Button-flat"
            >
              {trans.__('JUPYTERLITE ON GITHUB')}
            </a>
          </span>
        );
        const copyright = (
          <span className="jp-About-copyright">
            {trans.__('© 2021-, JupyterLite Contributors')}
          </span>
        );
        const body = (
          <div className="jp-About-body">
            {externalLinks}
            {copyright}
          </div>
        );

        return showDialog({
          title,
          body,
          buttons: [
            Dialog.createButton({
              label: trans.__('Dismiss'),
              className: 'jp-About-button jp-mod-reject jp-mod-styled',
            }),
          ],
        });
      },
    });

    if (palette) {
      palette.addItem({ command: CommandIDs.about, category });
    }

    if (menu) {
      menu.helpMenu.addGroup([{ command: CommandIDs.about }], 0);
    }
  },
};

/**
 * A plugin providing download commands in the file menu and command palette.
 */
const downloadPlugin: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:download',
  description: 'Provides file download commands.',
  autoStart: true,
  requires: [ITranslator, IDocumentManager],
  optional: [ICommandPalette, IFileBrowserFactory],
  activate: (
    app: JupyterFrontEnd,
    translator: ITranslator,
    docManager: IDocumentManager,
    palette: ICommandPalette | null,
    factory: IFileBrowserFactory | null,
  ) => {
    const trans = translator.load(I18N_BUNDLE);
    const { commands, serviceManager, shell } = app;
    const { contents } = serviceManager;

    const isEnabled = () => {
      const { currentWidget } = shell;
      return !!(currentWidget && docManager.contextForWidget(currentWidget));
    };

    const downloadContent = async (contentPath: string, fileName: string) => {
      const model = await contents.get(contentPath, { content: true });
      const element = document.createElement('a');
      if (
        model.type === 'notebook' ||
        model.format === 'json' ||
        model.mimetype === 'text/json'
      ) {
        const mime = model.mimetype ?? 'text/json';
        const content = JSON.stringify(model.content, null, 2);
        element.href = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
      } else if (model.format === 'text' || model.mimetype === 'text/plain') {
        const mime = model.mimetype ?? 'text/plain';
        element.href = `data:${mime};charset=utf-8,${encodeURIComponent(
          model.content,
        )}`;
      } else if (
        model.format === 'base64' ||
        model.mimetype === 'application/octet-stream'
      ) {
        const mime = model.mimetype ?? 'application/octet-stream';
        element.href = `data:${mime};base64,${model.content}`;
      } else {
        throw new Error(
          `Content whose mimetype is "${model.mimetype}" cannot be downloaded`,
        );
      }
      element.download = fileName;
      document.body.appendChild(element);
      element.click();
      document.body.removeChild(element);
    };

    commands.addCommand(CommandIDs.docmanagerDownload, {
      label: trans.__('Download'),
      caption: trans.__('Download the file to your computer'),
      describedBy: {
        args: {
          type: 'object',
          properties: {},
        },
      },
      isEnabled,
      execute: async () => {
        // Checks that shell.currentWidget is valid:
        const current = shell.currentWidget;
        if (!isEnabled() || !current) {
          return;
        }
        const context = docManager.contextForWidget(current);
        if (!context) {
          return showDialog({
            title: trans.__('Cannot Download'),
            body: trans.__('No context found for current widget!'),
            buttons: [Dialog.okButton({ label: trans.__('OK') })],
          });
        }
        await context.save();
        try {
          await downloadContent(context.path, context.path);
        } catch (e) {
          return showDialog({
            title: trans.__('Cannot Download'),
            body: JSON.stringify(e),
            buttons: [Dialog.okButton({ label: trans.__('OK') })],
          });
        }
      },
    });

    const category = trans.__('File Operations');

    if (palette) {
      palette.addItem({ command: CommandIDs.docmanagerDownload, category });
    }

    if (factory) {
      const { tracker } = factory;

      commands.addCommand(CommandIDs.filebrowserDownload, {
        describedBy: {
          args: {
            type: 'object',
            properties: {},
          },
        },
        execute: async () => {
          const widget = tracker.currentWidget;

          if (!widget) {
            return;
          }
          const selected = Array.from(widget.selectedItems());
          selected.forEach(async (item) => {
            if (item.type !== 'directory') {
              try {
                await downloadContent(item.path, item.name);
              } catch (e) {
                return showDialog({
                  title: trans.__('Cannot Download'),
                  body: JSON.stringify(e),
                  buttons: [Dialog.okButton({ label: trans.__('OK') })],
                });
              }
            }
          });
        },
        icon: (args) =>
          args['isMenu']
            ? undefined
            : downloadIcon.bindprops({ stylesheet: 'menuItem' }),
        label: trans.__('Download'),
      });
    }
  },
};

/**
 * The main application icon.
 */
const liteLogo: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:logo',
  description: 'Displays the JupyterLite logo in the top bar.',
  // marking as optional to not throw errors in Notebook
  optional: [ILabShell],
  autoStart: true,
  activate: (app: JupyterFrontEnd, labShell: ILabShell | null) => {
    if (!labShell) {
      return;
    }
    const logo = new Widget();
    liteIcon.element({
      container: logo.node,
      elementPosition: 'center',
      margin: '2px 2px 2px 8px',
      height: 'auto',
      width: '16px',
    });
    logo.id = 'jp-MainLogo';
    labShell.add(logo, 'top', { rank: 0 });
  },
};

/**
 * A plugin to provide the language server connection manager
 *
 * Currently does nothing until LSP is supported in JupyterLite
 */
const lspConnectionManager: JupyterFrontEndPlugin<ILSPDocumentConnectionManager> = {
  id: '@jupyterlite/application-extension:lsp-connection-manager',
  description: 'Provides the LSP document connection manager.',
  autoStart: true,
  requires: [IWidgetLSPAdapterTracker],
  provides: ILSPDocumentConnectionManager,
  activate: (app: JupyterFrontEnd, tracker: IWidgetLSPAdapterTracker) => {
    const languageServerManager = new (class extends LanguageServerManager {
      async fetchSessions(): Promise<void> {
        // no-op
      }
    })({
      settings: app.serviceManager.serverSettings,
    });

    const connectionManager = new DocumentConnectionManager({
      languageServerManager,
      adapterTracker: tracker,
    });

    return connectionManager;
  },
};

/**
 * A plugin to trigger a refresh of the commands when the shell layout changes.
 */
const notifyCommands: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:notify-commands',
  description: 'Notifies command changes on shell layout updates.',
  autoStart: true,
  optional: [ILabShell],
  activate: (app: JupyterFrontEnd, labShell: ILabShell | null) => {
    if (labShell) {
      labShell.layoutModified.connect(() => {
        app.commands.notifyCommandChanged();
      });
    }
  },
};

/**
 * A custom opener plugin to pass the path to documents as
 * query string parameters.
 */
const opener: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:opener',
  description: 'Opens documents from URL path query parameters.',
  autoStart: true,
  requires: [IRouter, IDocumentManager, ITranslator],
  optional: [ILabShell, ISettingRegistry],
  activate: (
    app: JupyterFrontEnd,
    router: IRouter,
    docManager: IDocumentManager,
    translator: ITranslator,
    labShell: ILabShell | null,
    settingRegistry: ISettingRegistry | null,
  ): void => {
    const { commands, docRegistry } = app;
    const { contents } = docManager.services;
    const trans = translator.load(I18N_BUNDLE);

    /**
     * Build the URL of a Notebook page, with optional query parameters.
     */
    const pageUrl = (page: string, params?: URLSearchParams): string => {
      const url = new URL(URLExt.join(PageConfig.getBaseUrl(), page, 'index.html'));
      url.search = params?.toString() ?? '';
      return url.toString();
    };

    /**
     * Find the widget factory to open a file with, honoring the default viewers.
     */
    const findFactory = async (file: string): Promise<string> => {
      let defaultFactory = docRegistry.defaultWidgetFactory(file).name;

      // Explicitly get the default viewers from the settings because
      // JupyterLab might not have had the time to load the settings yet (race condition)
      // Relevant code: https://github.com/jupyterlab/jupyterlab/blob/d56ff811f39b3c10c6d8b6eb27a94624b753eb53/packages/docmanager-extension/src/index.tsx#L265-L293
      if (settingRegistry) {
        const settings = await settingRegistry.load(JUPYTERLAB_DOCMANAGER_PLUGIN_ID);
        const defaultViewers = settings.get('defaultViewers').composite as {
          [ft: string]: string;
        };
        const types = docRegistry.getFileTypesForPath(file);
        types.forEach((ft) => {
          if (
            defaultViewers[ft.name] !== undefined &&
            docRegistry.getWidgetFactory(defaultViewers[ft.name])
          ) {
            defaultFactory = defaultViewers[ft.name];
          }
        });
      }
      return defaultFactory;
    };

    /**
     * Resolve an `open-with` value to a widget factory name.
     *
     * The value is a widget factory name, a file type name or a file extension,
     * as for the `open-with` query parameter of JupyterLab and Jupyter Notebook.
     */
    const resolveOpenWith = (openWith: string): string | undefined => {
      const factory = docRegistry.getWidgetFactory(openWith);
      if (factory) {
        return factory.name;
      }
      const extension = (
        openWith.startsWith('.') ? openWith : `.${openWith}`
      ).toLowerCase();
      const fileType =
        docRegistry.getFileType(openWith) ??
        Array.from(docRegistry.fileTypes()).find((fileType) =>
          fileType.extensions.some((value) => value.toLowerCase() === extension),
        );
      const name = fileType
        ? docRegistry.preferredWidgetFactories(fileType)[0]?.name
        : undefined;
      if (!name) {
        console.warn(
          `No viewer matches open-with value "${openWith}", using the default viewer.`,
        );
      }
      return name;
    };

    /**
     * Resolve the `factory` and `open-with` query parameters to a widget factory
     * name, or `undefined` for the default viewer.
     *
     * `factory` is kept for existing links: it takes an exact widget factory name
     * and has priority.
     */
    const resolveFactory = (urlParams: URLSearchParams): string | undefined => {
      const factory = urlParams.get('factory');
      if (factory === null) {
        const openWith = urlParams.get('open-with');
        return openWith ? resolveOpenWith(openWith) : undefined;
      }
      // Older versions of the document opener wrote `default` in links.
      if (factory === 'default') {
        return undefined;
      }
      const widgetFactory = docRegistry.getWidgetFactory(factory);
      if (!widgetFactory) {
        console.warn(`No widget factory named "${factory}", using the default viewer.`);
      }
      return widgetFactory?.name;
    };

    /**
     * The Notebook page for a widget factory: the notebook page and the edit
     * page load different plugins.
     */
    const factoryPage = (factory: string): string =>
      factory.includes('Notebook') ? 'notebooks' : 'edit';

    /**
     * Report a path that cannot be opened, offering to open the file browser
     * from the single-document pages.
     */
    const showNotFound = async (path: string, page: string): Promise<void> => {
      const buttons =
        page === 'tree'
          ? [Dialog.okButton({ label: trans.__('OK') })]
          : [
              Dialog.cancelButton({ label: trans.__('Close') }),
              Dialog.okButton({ label: trans.__('Open File Browser') }),
            ];
      const result = await showDialog({
        title: trans.__('Cannot Open File'),
        body: trans.__(
          'Could not find "%1". Check that the path is correct. If the file was created in JupyterLite, it is only available in the browser where it was created.',
          path,
        ),
        buttons,
      });
      if (page !== 'tree' && result.button.accept) {
        window.location.replace(pageUrl('tree'));
      }
    };

    let routed = false;
    router.routed.connect(() => {
      routed = true;
    });

    /**
     * Show a directory in the file browser of the tree page.
     */
    const showDirectory = (path: string): void => {
      // Jupyter Notebook restores the file browser in the tree path on the
      // first route, so only navigate on later ones (e.g. browser history)
      PageConfig.setOption('treePath', path);
      if (routed) {
        void commands.execute('filebrowser:go-to-path', {
          path,
          dontShowBrowser: true,
        });
      }
    };

    const command = 'router:tree';
    commands.addCommand(command, {
      describedBy: {
        args: {
          type: 'object',
          properties: {
            request: {
              type: 'string',
              description:
                'The routed URL request with the router base omitted, including the query string and hash if present.',
            },
            search: {
              type: 'string',
              description:
                'The URL search string containing query parameters, including any path values to open.',
            },
          },
        },
      },
      execute: async (args: any) => {
        const parsed = args as IRouter.ILocation;
        const { request, search } = parsed;
        if (!request.match(URL_PATTERN)) {
          return;
        }

        const page = PageConfig.getOption('notebookPage');
        const urlParams = new URLSearchParams(search);
        const paths = urlParams.getAll('path').filter((path) => path);
        if (paths.length === 0) {
          // Land on the file browser instead, like Jupyter Notebook does
          if (page === 'notebooks' || page === 'edit') {
            window.location.replace(pageUrl('tree'));
          } else if (page === 'tree') {
            showDirectory('');
          }
          return;
        }
        const [file] = paths;

        if (page === 'tree' || page === 'notebooks' || page === 'edit') {
          let model: Contents.IModel;
          try {
            model = await contents.get(file, { content: false });
          } catch {
            void showNotFound(file, page);
            return;
          }
          if (model.type === 'directory') {
            if (page === 'tree') {
              showDirectory(model.path);
            } else {
              window.location.replace(
                pageUrl('tree', new URLSearchParams({ path: model.path })),
              );
            }
            return;
          }
          if (page === 'tree') {
            const factory =
              resolveFactory(urlParams) ?? docRegistry.defaultWidgetFactory(file).name;
            window.location.replace(pageUrl(factoryPage(factory), urlParams));
            return;
          }
          const defaultFactory = await findFactory(file);
          const factory = resolveFactory(urlParams) ?? defaultFactory;
          const isRequested = urlParams.has('factory') || urlParams.has('open-with');
          if (isRequested && factoryPage(factory) !== page) {
            urlParams.delete('factory');
            if (factory === defaultFactory) {
              urlParams.delete('open-with');
            } else {
              urlParams.set('open-with', factory);
            }
            window.location.replace(pageUrl(factoryPage(factory), urlParams));
            return;
          }
          const kernelPreference =
            urlParams.get('kernel') === 'none'
              ? { shouldStart: false, shouldReuse: false }
              : undefined;
          const widget = docManager.openOrReveal(
            file,
            factory,
            undefined,
            { ref: '_noref' },
            kernelPreference,
          );
          if (kernelPreference && widget) {
            const { sessionContext } = widget.context;
            /**
             * `kernel=none` only describes how to open the notebook. Drop it
             * as soon as a kernel runs, so a reload reconnects to that session.
             */
            const clearNoKernelQuery = () => {
              if (!sessionContext.session?.kernel) {
                return;
              }
              const url = new URL(window.location.href);
              url.searchParams.delete('kernel');
              window.history.replaceState(window.history.state, '', url.toString());
              sessionContext.kernelChanged.disconnect(clearNoKernelQuery);
            };
            sessionContext.kernelChanged.connect(clearNoKernelQuery);
            clearNoKernelQuery();
          }
          return;
        }

        if (page === 'consoles') {
          void commands.execute('console:create', { path: file });
          return;
        }

        // open all files in the lab interface
        const openWith = urlParams.get('open-with');
        const factory = openWith ? resolveOpenWith(openWith) : undefined;
        paths.forEach((file) => docManager.openOrReveal(file, factory));
        const url = new URL(URLExt.join(PageConfig.getBaseUrl(), request));
        // only remove the parameters of the files to open
        url.searchParams.delete('path');
        url.searchParams.delete('open-with');
        const { pathname, search: labSearch } = url;
        router.navigate(`${pathname}${labSearch}`, { skipRouting: true });

        if (labShell) {
          // open the folder where the files are located on startup
          const showInBrowser = () => {
            void commands.execute('docmanager:show-in-file-browser');
            labShell.currentChanged.disconnect(showInBrowser);
          };

          labShell.currentChanged.connect(showInBrowser);
        }
      },
    });

    // A lower rank runs first: the Jupyter Notebook tree resolver (rank 100)
    // must see the tree path set above
    router.register({ command, pattern: URL_PATTERN, rank: 50 });
  },
};

/**
 * A plugin to keep the tree page URL loadable on a static server.
 *
 * Jupyter Notebook rewrites the URL to `/tree/<directory>` when browsing folders,
 * which does not exist as a static file: use `/tree/index.html?path=<directory>`.
 */
const treeUrl: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:tree-url',
  description: 'Reflects the file browser directory in the tree page URL.',
  autoStart: true,
  requires: [ILiteRouter],
  activate: (app: JupyterFrontEnd, router: ILiteRouter): void => {
    if (PageConfig.getOption('notebookPage') !== 'tree') {
      return;
    }
    const treePath = new URL(URLExt.join(PageConfig.getBaseUrl(), 'tree')).pathname;
    const indexPath = `${treePath}/index.html`;
    router.addTransformer({
      id: treeUrl.id,
      transform: ({ url, options }) => {
        const { pathname } = url;
        const isTree = pathname === treePath || pathname.startsWith(`${treePath}/`);
        if (isTree && pathname !== indexPath) {
          const directory = decodeURIComponent(pathname.slice(treePath.length + 1));
          url.pathname = indexPath;
          if (directory) {
            url.searchParams.set('path', directory);
            // keep the folder separators readable in the shareable URL
            url.search = url.search.replace(/%2F/g, '/');
          } else {
            url.searchParams.delete('path');
          }
        }
        return { url, options };
      },
    });
  },
};

/**
 * A plugin installing the service worker.
 */
const serviceWorkerManagerPlugin: JupyterFrontEndPlugin<IServiceWorkerManager> = {
  id: '@jupyterlite/application-extension:service-worker-manager',
  description: 'Installs and manages the service worker.',
  autoStart: true,
  provides: IServiceWorkerManager,
  optional: [IKernelClient],
  activate: (app: JupyterFrontEnd, kernelClient?: IKernelClient) => {
    const { contents } = app.serviceManager;
    const serviceWorkerManager = new ServiceWorkerManager({ contents });
    if (kernelClient !== undefined) {
      serviceWorkerManager.registerStdinHandler(
        'kernel',
        kernelClient.handleStdin.bind(kernelClient),
      );
    }
    return serviceWorkerManager;
  },
};

/**
 * A custom plugin to share a link to a file.
 *
 * This url can be used to open a particular file in JupyterLab.
 * It also adds the corresponding room if RTC is enabled.
 *
 */
const shareFile: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:share-file',
  description: 'Adds a command to copy a shareable link to a file.',
  requires: [IFileBrowserFactory, ITranslator],
  autoStart: true,
  activate: (
    app: JupyterFrontEnd,
    factory: IFileBrowserFactory,
    translator: ITranslator,
  ): void => {
    const trans = translator.load(I18N_BUNDLE);
    const { commands, docRegistry } = app;
    const { tracker } = factory;

    commands.addCommand(CommandIDs.copyShareableLink, {
      describedBy: {
        args: {
          type: 'object',
          properties: {},
        },
      },
      execute: () => {
        const widget = tracker.currentWidget;
        if (!widget) {
          return;
        }

        const baseUrl = PageConfig.getBaseUrl();
        let appUrl = PageConfig.getOption('appUrl');

        const models = Array.from(
          filter(widget.selectedItems(), (item) => item.type !== 'directory'),
        );

        if (!models.length) {
          return;
        }

        // In the notebook application:
        // - only copy the first element
        // - open /notebooks if it's a notebook, /edit otherwise
        if (appUrl === '/tree') {
          const [model] = models;
          const defaultFactory = docRegistry.defaultWidgetFactory(model.path);
          if (defaultFactory.name === 'Notebook') {
            appUrl = '/notebooks';
          } else {
            appUrl = '/edit';
          }
        }

        const url = new URL(URLExt.join(baseUrl, appUrl, 'index.html'));
        models.forEach((model) => {
          url.searchParams.append('path', model.path);
        });
        Clipboard.copyToSystem(url.href);
      },
      isVisible: () =>
        !!tracker.currentWidget &&
        Array.from(tracker.currentWidget.selectedItems()).length >= 1,
      icon: linkIcon.bindprops({ stylesheet: 'menuItem' }),
      label: trans.__('Copy Shareable Link'),
    });
  },
};

/**
 * A plugin to add a command for clearing browser data.
 */
const clearBrowserData: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:clear-browser-data',
  description: 'Adds a command to clear browser storage data.',
  autoStart: true,
  requires: [ITranslator],
  optional: [
    ICommandPalette,
    ISettingManager,
    IDefaultDrive,
    IDefaultFileBrowser,
    IWorkspaceManager,
  ],
  activate: (
    app: JupyterFrontEnd,
    translator: ITranslator,
    palette: ICommandPalette | null,
    settingManager: Setting.IManager | null,
    defaultDrive: Contents.IDrive | null,
    defaultFileBrowser: IDefaultFileBrowser | null,
    workspaceManager: Workspace.IManager | null,
  ): void => {
    const { commands } = app;
    const trans = translator.load(I18N_BUNDLE);
    const category = trans.__('Help');

    const isBrowserStorageDrive = defaultDrive instanceof BrowserStorageDrive;
    const isLiteSettingsManager = settingManager instanceof Settings;
    const isLiteWorkspaceManager = workspaceManager instanceof LiteWorkspaceManager;

    if (!isBrowserStorageDrive && !isLiteSettingsManager && !isLiteWorkspaceManager) {
      // not available if none of the default managers
      // are the ones provided by JupyterLite by default
      return;
    }

    // Add a CSS class to the drive if it is a BrowserStorageDrive for the context menu entry
    if (isBrowserStorageDrive && defaultFileBrowser) {
      defaultFileBrowser.addClass('jp-BrowserStorageDrive');
    }

    const clearData = async (options: ClearDataDialog.IClearOptions): Promise<void> => {
      const { clearSettings, clearContents, clearWorkspaces } = options;
      const promises: Promise<void>[] = [];

      if (clearContents && isBrowserStorageDrive) {
        const browserStorageDrive = defaultDrive as BrowserStorageDrive;
        promises.push(browserStorageDrive.clearStorage());
      }

      if (clearSettings && isLiteSettingsManager) {
        const settings = settingManager as Settings;
        promises.push(settings.clear());
      }

      if (clearWorkspaces && isLiteWorkspaceManager) {
        const workspace = workspaceManager as any;
        promises.push(workspace.clear());
      }

      await Promise.all(promises);

      window.location.reload();
    };

    commands.addCommand(CommandIDs.clearBrowserData, {
      label: trans.__('Clear Browser Data'),
      describedBy: {
        args: {
          type: 'object',
          properties: {
            isPalette: { type: 'boolean' },
          },
        },
      },
      icon: (args) => (args['isPalette'] ? undefined : clearIcon),
      execute: async () => {
        // Pass the availability information to the dialog
        const availability = {
          canClearSettings: isLiteSettingsManager && !!settingManager,
          canClearContents: isBrowserStorageDrive && !!defaultDrive,
          canClearWorkspaces: isLiteWorkspaceManager && !!workspaceManager,
        };

        const body = new ClearDataDialog({
          translator,
          availability,
        });

        const result = await showDialog({
          title: trans.__('Clear Browser Data'),
          body,
          buttons: [
            Dialog.cancelButton({ label: trans.__('Cancel') }),
            Dialog.warnButton({ label: trans.__('Clear') }),
          ],
        });
        if (result.button.accept) {
          return clearData(body.getValue());
        }
        return await Promise.resolve();
      },
    });

    if (palette) {
      palette.addItem({ command: CommandIDs.clearBrowserData, category });
    }
  },
};

/**
 * A plugin to configure the application mode (single-document vs multiple-document)
 */
const modeSupport: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:mode-support',
  description: 'Configures the application layout mode.',
  autoStart: true,
  optional: [ILabShell, IRouter],
  activate: (
    app: JupyterFrontEnd,
    labShell: ILabShell | null,
    router: IRouter | null,
  ) => {
    // only effective in JupyterLab
    if (!labShell) {
      return;
    }

    // Query string parameter has higher priority
    const url = new URL(window.location.href);
    const urlMode = url.searchParams.get('mode');
    const mode = urlMode || PageConfig.getOption('mode') || 'multiple-document';

    // Wait for the app to be restored before setting the mode
    // so the switch button has time to set the signal
    app.restored.then(() => {
      // Only set the mode if it's valid
      if (mode === 'single-document' || mode === 'multiple-document') {
        labShell.mode = mode;

        // Update PageConfig to match the effective mode
        PageConfig.setOption('mode', mode);
      }
    });

    // Watch the mode and update the URL to reflect the change
    labShell.modeChanged.connect((_, newMode: DockPanel.Mode) => {
      const currentUrl = new URL(window.location.href);
      const currentUrlMode = currentUrl.searchParams.get('mode');

      // Update the URL parameter if it differs from the new mode
      if (currentUrlMode !== newMode) {
        currentUrl.searchParams.set('mode', newMode as string);
        if (router) {
          const { pathname, search } = currentUrl;
          router.navigate(`${pathname}${search}`, { skipRouting: true });
        }
      }

      PageConfig.setOption('mode', newMode);
    });
  },
};

/**
 * A plugin to print notebooks in the browser, as there is no server to convert
 * them with nbconvert.
 */
const print: JupyterFrontEndPlugin<void> = {
  id: '@jupyterlite/application-extension:print',
  description: 'Prints notebooks in the browser.',
  autoStart: true,
  requires: [IEditorLanguageRegistry],
  activate: (app: JupyterFrontEnd, languages: IEditorLanguageRegistry): void => {
    app.docRegistry.addWidgetExtension('Notebook', {
      createNew: (panel: NotebookPanel): void => {
        panel[Printing.symbol] = () => async () => {
          const { printNotebook } = await import('./print');
          await printNotebook(panel, languages);
        };
      },
    });
  },
};

const plugins: JupyterFrontEndPlugin<any>[] = [
  about,
  clearBrowserData,
  downloadPlugin,
  liteRouter,
  liteLogo,
  lspConnectionManager,
  modeSupport,
  notifyCommands,
  opener,
  print,
  router,
  serviceWorkerManagerPlugin,
  shareFile,
  siteDrive,
  treeUrl,
];

export default plugins;
