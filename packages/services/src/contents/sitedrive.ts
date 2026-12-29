// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { PathExt } from '@jupyterlab/coreutils';

import type { Contents } from '@jupyterlab/services';
import { ServerConnection } from '@jupyterlab/services';

import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import { MIME } from './tokens';

type IModel = Contents.IModel;

const encoder = new TextEncoder();

/**
 * The name of the site drive.
 */
export const SITE_DRIVE_NAME = 'JupyterLite';

/**
 * The configuration files exposed by the site drive.
 */
const CONFIGURATION_FILES = [
  'jupyter-lite.json',
  'jupyter-lite.ipynb',
  'overrides.json',
  'custom/custom.css',
];

/**
 * A read-only drive exposing generated JupyterLite configuration files.
 */
export class SiteDrive implements Contents.IDrive {
  /**
   * Construct a new site drive.
   */
  constructor(options: SiteDrive.IOptions) {
    this._serverSettings = options.serverSettings ?? ServerConnection.makeSettings();
    this.ready = this._loadConfigurationFiles(options.rootUrl, options.applicationUrl);
  }

  /**
   * A promise that resolves when the configuration files are ready.
   */
  readonly ready: Promise<void>;

  /**
   * Dispose the drive.
   */
  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this._isDisposed = true;
    Signal.clearData(this);
  }

  /**
   * Whether the drive is disposed.
   */
  get isDisposed(): boolean {
    return this._isDisposed;
  }

  /**
   * The name of the drive.
   */
  get name(): string {
    return SITE_DRIVE_NAME;
  }

  /**
   * The server settings of the drive.
   */
  get serverSettings(): ServerConnection.ISettings {
    return this._serverSettings;
  }

  /**
   * A signal emitted when a file operation takes place.
   */
  get fileChanged(): ISignal<Contents.IDrive, Contents.IChangedArgs> {
    return this._fileChanged;
  }

  /**
   * Get a file or directory as a read-only model.
   */
  async get(path: string, options?: Contents.IFetchOptions): Promise<IModel> {
    await this.ready;
    path = Private.normalizePath(path);

    const file = this._files.get(path);
    if (file) {
      const format = options?.format ?? file.format;
      const content = options?.content
        ? Private.convertContent(file.content, format)
        : null;
      return {
        name: file.name,
        path,
        last_modified: this._timestamp,
        created: this._timestamp,
        format,
        mimetype: file.mimetype,
        content,
        size: file.size,
        writable: false,
        type: file.type,
      };
    }

    const directories = Private.virtualDirectories(this._files);
    if (!directories.has(path)) {
      throw new Error(`Could not find content with path ${path}`);
    }

    let content: IModel[] | null = null;
    if (options?.content) {
      const children = new Map<string, IModel>();
      for (const directory of directories) {
        if (directory && PathExt.dirname(directory) === path) {
          const model = Private.directoryModel(directory, null, this._timestamp);
          children.set(model.name, model);
        }
      }
      for (const entry of this._files.values()) {
        if (PathExt.dirname(entry.path) === path) {
          children.set(entry.name, Private.fileMetadata(entry, this._timestamp));
        }
      }
      content = Array.from(children.values()).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    }
    return Private.directoryModel(path, content, this._timestamp);
  }

  /**
   * Get a download URL for a file.
   */
  async getDownloadUrl(path: string): Promise<string> {
    await this.ready;
    path = Private.normalizePath(path);

    const file = this._files.get(path);
    if (!file) {
      throw new Error(`Cannot download content with path ${path}`);
    }
    return file.url;
  }

  /**
   * Create a new untitled file - not supported by the read-only drive.
   */
  async newUntitled(options?: Contents.ICreateOptions): Promise<IModel> {
    throw Private.readOnlyError();
  }

  /**
   * Copy a file - not supported by the read-only drive.
   */
  async copy(path: string, toDir: string): Promise<IModel> {
    throw Private.readOnlyError();
  }

  /**
   * Rename a file - not supported by the read-only drive.
   */
  async rename(oldLocalPath: string, newLocalPath: string): Promise<IModel> {
    throw Private.readOnlyError();
  }

  /**
   * Save a file - not supported by the read-only drive.
   */
  async save(
    path: string,
    options: Partial<IModel> & Contents.IContentProvisionOptions = {},
  ): Promise<IModel> {
    throw Private.readOnlyError();
  }

  /**
   * Delete a file - not supported by the read-only drive.
   */
  async delete(path: string): Promise<void> {
    throw Private.readOnlyError();
  }

  /**
   * Create a checkpoint - not supported by the read-only drive.
   */
  async createCheckpoint(path: string): Promise<Contents.ICheckpointModel> {
    throw Private.readOnlyError();
  }

  /**
   * List the checkpoints for a file - always empty for the read-only drive.
   */
  async listCheckpoints(path: string): Promise<Contents.ICheckpointModel[]> {
    return [];
  }

  /**
   * Restore a checkpoint - not supported by the read-only drive.
   */
  async restoreCheckpoint(path: string, checkpointID: string): Promise<void> {
    throw Private.readOnlyError();
  }

  /**
   * Delete a checkpoint - not supported by the read-only drive.
   */
  async deleteCheckpoint(path: string, checkpointID: string): Promise<void> {
    throw Private.readOnlyError();
  }

  /**
   * Load known configuration files from the generated site.
   */
  private async _loadConfigurationFiles(
    rootUrl: string,
    applicationUrl: string,
  ): Promise<void> {
    const application = Private.directoryUrl(applicationUrl);
    const root = Private.directoryUrl(rootUrl, application.href);
    const locations = [{ path: '', url: root.href }];
    const applicationPath = Private.relativePath(root.href, application.href);
    if (applicationPath) {
      locations.push({ path: applicationPath, url: application.href });
    }

    const requests = locations.flatMap((location) => {
      return CONFIGURATION_FILES.map((name) => ({
        path: PathExt.join(location.path, name),
        url: new URL(name, location.url).href,
      }));
    });

    const settings = this.serverSettings;
    await Promise.all(
      requests.map(async ({ path, url }) => {
        try {
          const request = new settings.Request(url, settings.init);
          const response = await settings.fetch.call(null, request);
          if (!response.ok) {
            return;
          }
          const content = await response.text();
          const isCSS = path.endsWith('.css');
          // ignore invalid files, such as an HTML fallback page served with a 200
          // status for a missing file; like the browser, only accept text/css for CSS
          if (isCSS) {
            if (!response.headers.get('Content-Type')?.startsWith(MIME.CSS)) {
              return;
            }
          } else {
            JSON.parse(content);
          }
          Private.addFile(this._files, {
            path,
            url,
            content,
            format: path.endsWith('.ipynb') ? 'json' : 'text',
            mimetype: isCSS ? MIME.CSS : MIME.JSON,
            type: path.endsWith('.ipynb') ? 'notebook' : 'file',
          });
        } catch {
          // These generated files are optional.
        }
      }),
    );
  }

  private _files = new Map<string, Private.IVirtualFile>();
  private _fileChanged = new Signal<Contents.IDrive, Contents.IChangedArgs>(this);
  private _isDisposed = false;
  private _serverSettings: ServerConnection.ISettings;
  private _timestamp = new Date().toISOString();
}

/**
 * A namespace for site drive options.
 */
export namespace SiteDrive {
  /**
   * The options used to create a site drive.
   */
  export interface IOptions {
    /**
     * The URL of the current JupyterLite application.
     */
    applicationUrl: string;

    /**
     * The URL of the JupyterLite site root.
     */
    rootUrl: string;

    /**
     * The server settings of the drive.
     */
    serverSettings?: ServerConnection.ISettings;
  }
}

namespace Private {
  /**
   * An in-memory file exposed by the site drive.
   */
  export interface IVirtualFile {
    content: string;
    format: Contents.FileFormat;
    mimetype: string;
    name: string;
    path: string;
    size: number;
    type: Contents.ContentType;
    url: string;
  }

  /**
   * Add a file to the file map, deriving its name and size from its path and
   * content.
   */
  export function addFile(
    files: Map<string, IVirtualFile>,
    file: Omit<IVirtualFile, 'name' | 'size'>,
  ): void {
    files.set(file.path, {
      ...file,
      name: PathExt.basename(file.path),
      size: encoder.encode(file.content).length,
    });
  }

  /**
   * Convert file content to the requested format.
   */
  export function convertContent(
    content: string,
    format: Contents.FileFormat,
  ): string | object {
    if (format === 'json') {
      return JSON.parse(content);
    }
    if (format === 'base64') {
      return encodeBase64(encoder.encode(content));
    }
    return content;
  }

  /**
   * Create a contents model for a directory.
   */
  export function directoryModel(
    path: string,
    content: IModel[] | null,
    timestamp: string,
  ): IModel {
    return {
      name: path ? PathExt.basename(path) : '',
      path,
      last_modified: timestamp,
      created: timestamp,
      format: 'json',
      mimetype: MIME.JSON,
      content,
      size: 0,
      writable: false,
      type: 'directory',
    };
  }

  /**
   * Encode bytes as a base64 string.
   */
  export function encodeBase64(content: Uint8Array): string {
    let binary = '';
    for (const byte of content) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  }

  /**
   * Create a contents model for a file, without its content.
   */
  export function fileMetadata(file: IVirtualFile, timestamp: string): IModel {
    return {
      name: file.name,
      path: file.path,
      last_modified: timestamp,
      created: timestamp,
      format: file.format,
      mimetype: file.mimetype,
      content: null,
      size: file.size,
      writable: false,
      type: file.type,
    };
  }

  /**
   * Normalize a drive-local path.
   */
  export function normalizePath(path: string): string {
    return path.replace(/^\//, '');
  }

  /**
   * Create the error thrown for write operations.
   */
  export function readOnlyError(): Error {
    return new Error('The JupyterLite site drive is read-only.');
  }

  /**
   * Resolve and normalize a URL that represents a directory.
   */
  export function directoryUrl(url: string, baseUrl?: string): URL {
    const directory = new URL(url, baseUrl);
    directory.pathname = directory.pathname.replace(/\/?$/, '/');
    directory.search = '';
    directory.hash = '';
    return directory;
  }

  /**
   * Compute the path of a URL relative to a root URL, or `null` if the URL is
   * not below the root.
   */
  export function relativePath(rootUrl: string, applicationUrl: string): string | null {
    const application = directoryUrl(applicationUrl);
    const root = directoryUrl(rootUrl, application.href);
    const rootPath = root.pathname;
    const applicationPath = application.pathname;
    if (root.origin !== application.origin || !applicationPath.startsWith(rootPath)) {
      return null;
    }
    return decodeURIComponent(
      applicationPath.slice(rootPath.length).replace(/\/$/, ''),
    );
  }

  /**
   * List the directories implied by the file paths, including the root.
   */
  export function virtualDirectories(files: Map<string, IVirtualFile>): Set<string> {
    const directories = new Set<string>(['']);
    for (const path of files.keys()) {
      const parts = path.split('/');
      for (let index = 1; index < parts.length; index++) {
        directories.add(parts.slice(0, index).join('/'));
      }
    }
    return directories;
  }
}
