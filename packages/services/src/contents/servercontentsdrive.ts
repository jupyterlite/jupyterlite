// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { PageConfig, PathExt, URLExt } from '@jupyterlab/coreutils';

import type { Contents } from '@jupyterlab/services';
import { ServerConnection } from '@jupyterlab/services';

import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import { FILE, MIME } from './tokens';
import { notFoundError, notUtf8Error, readOnlyError } from './tools';

type IModel = Contents.IModel;

/**
 * The name of the server contents drive.
 */
export const SERVER_CONTENTS_DRIVE_NAME = 'ServerContents';

const decoder = new TextDecoder('utf-8');
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * A read-only drive for the contents served with the JupyterLite site.
 *
 * `jupyter lite build` copies the files to `files/`, and indexes each
 * directory in `api/contents/{path}/all.json`.
 */
export class ServerContentsDrive implements Contents.IDrive {
  /**
   * Construct a new server contents drive.
   */
  constructor(options: ServerContentsDrive.IOptions = {}) {
    this._serverSettings = options.serverSettings ?? ServerConnection.makeSettings();
  }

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
    return SERVER_CONTENTS_DRIVE_NAME;
  }

  /**
   * The server settings of the drive.
   */
  get serverSettings(): ServerConnection.ISettings {
    return this._serverSettings;
  }

  /**
   * A signal emitted when a file operation takes place. It never fires.
   */
  get fileChanged(): ISignal<Contents.IDrive, Contents.IChangedArgs> {
    return this._fileChanged;
  }

  /**
   * Get a file or directory.
   */
  async get(path: string, options?: Contents.IFetchOptions): Promise<IModel> {
    path = path.replace(/^\//, '');

    if (path === '') {
      return {
        name: '',
        path,
        last_modified: new Date(0).toISOString(),
        created: new Date(0).toISOString(),
        format: 'json',
        mimetype: MIME.JSON,
        content: options?.content ? await this._getChildren(path) : null,
        size: 0,
        writable: true,
        type: 'directory',
      };
    }

    const parent = await this._getDirectory(PathExt.dirname(path));
    const model = parent.get(PathExt.basename(path));
    if (!model) {
      throw notFoundError(path);
    }

    if (!options?.content) {
      return {
        ...model,
        size: model.size ?? 0,
        format: options?.format ?? model.format,
        content: null,
      };
    }

    if (model.type === 'directory') {
      return {
        ...model,
        format: 'json',
        mimetype: MIME.JSON,
        content: await this._getChildren(path),
        size: 0,
      };
    }

    return this._getFile(model, options.format);
  }

  /**
   * Get the download URL of a file.
   */
  async getDownloadUrl(path: string): Promise<string> {
    return Private.fileUrl(path.replace(/^\//, ''));
  }

  /**
   * Create a new untitled file - not supported by the read-only drive.
   */
  async newUntitled(options?: Contents.ICreateOptions): Promise<IModel> {
    throw readOnlyError(options?.path ?? '');
  }

  /**
   * Copy a file - not supported by the read-only drive.
   */
  async copy(path: string, toDir: string): Promise<IModel> {
    throw readOnlyError(toDir);
  }

  /**
   * Rename a file - not supported by the read-only drive.
   */
  async rename(oldPath: string, newPath: string): Promise<IModel> {
    throw readOnlyError(oldPath);
  }

  /**
   * Save a file - not supported by the read-only drive.
   */
  async save(
    path: string,
    options: Partial<IModel> & Contents.IContentProvisionOptions = {},
  ): Promise<IModel> {
    throw readOnlyError(path);
  }

  /**
   * Delete a file - not supported by the read-only drive.
   */
  async delete(path: string): Promise<void> {
    throw readOnlyError(path);
  }

  /**
   * Create a checkpoint - not supported by the read-only drive.
   */
  async createCheckpoint(path: string): Promise<Contents.ICheckpointModel> {
    throw readOnlyError(path);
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
    throw readOnlyError(path);
  }

  /**
   * Delete a checkpoint - not supported by the read-only drive.
   */
  async deleteCheckpoint(path: string, checkpointID: string): Promise<void> {
    throw readOnlyError(path);
  }

  /**
   * Fetch a file from `files/`, and add its content to the model.
   */
  private async _getFile(model: IModel, format?: Contents.FileFormat): Promise<IModel> {
    const response = await fetch(Private.fileUrl(model.path));
    if (!response.ok) {
      throw notFoundError(model.path);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());

    let mimetype = model.mimetype || response.headers.get('Content-Type') || '';
    const ext = PathExt.extname(model.name);
    let fileFormat: Contents.FileFormat;
    if (
      model.type === 'notebook' ||
      FILE.hasFormat(ext, 'json') ||
      mimetype.includes('json') ||
      model.path.match(/\.(ipynb|[^/]*json[^/]*)$/)
    ) {
      fileFormat = 'json';
      mimetype = model.mimetype || MIME.JSON;
    } else if (FILE.hasFormat(ext, 'text') || mimetype.includes('text')) {
      fileFormat = 'text';
      mimetype = mimetype || MIME.PLAIN_TEXT;
    } else {
      fileFormat = 'base64';
      mimetype = mimetype || MIME.OCTET_STREAM;
    }

    format = format ?? fileFormat;
    let content: unknown;
    if (format === 'base64') {
      content = Private.encodeBase64(bytes);
    } else {
      // Like Jupyter Server, do not return binary data as text.
      const text = Private.decode(bytes, model.path, fileFormat === 'base64');
      content = format === 'json' ? JSON.parse(text) : text;
    }

    return {
      ...model,
      content,
      format,
      mimetype,
      size: bytes.length,
    };
  }

  /**
   * List the models in a directory.
   */
  private async _getChildren(path: string): Promise<IModel[]> {
    return Array.from((await this._getDirectory(path)).values());
  }

  /**
   * Get the index of a directory, keyed by file name.
   *
   * The index is read once, and concurrent requests share the same read.
   */
  private _getDirectory(path: string): Promise<Map<string, IModel>> {
    let directory = this._directories.get(path);
    if (!directory) {
      directory = this._fetchDirectory(path);
      this._directories.set(path, directory);
    }
    return directory;
  }

  /**
   * Read the index of a directory. A directory that has no index is empty.
   */
  private async _fetchDirectory(path: string): Promise<Map<string, IModel>> {
    const content = new Map<string, IModel>();

    // The contents are indexed only if the build wrote the file name
    const allJsonFile = PageConfig.getOption('contentsAllJsonFile');
    if (!allJsonFile) {
      return content;
    }

    // Only the directories in the index of their parent have an index
    if (path !== '') {
      const parent = await this._getDirectory(PathExt.dirname(path));
      if (parent.get(PathExt.basename(path))?.type !== 'directory') {
        return content;
      }
    }

    const apiURL = URLExt.join(
      PageConfig.getBaseUrl(),
      'api/contents',
      URLExt.encodeParts(path),
      allJsonFile,
    );

    try {
      const response = await fetch(apiURL);
      const json = JSON.parse(await response.text());
      for (const file of json['content'] as IModel[]) {
        content.set(file.name, file);
      }
    } catch (err) {
      console.warn(
        `don't worry, about ${err}... nothing's broken. If there had been a
        file at ${apiURL}, you might see some more files.`,
      );
    }

    return content;
  }

  private _directories = new Map<string, Promise<Map<string, IModel>>>();
  private _fileChanged = new Signal<Contents.IDrive, Contents.IChangedArgs>(this);
  private _isDisposed = false;
  private _serverSettings: ServerConnection.ISettings;
}

/**
 * A namespace for server contents drive options.
 */
export namespace ServerContentsDrive {
  /**
   * The options used to create a server contents drive.
   */
  export interface IOptions {
    /**
     * The server settings of the drive.
     */
    serverSettings?: ServerConnection.ISettings;
  }
}

namespace Private {
  /**
   * Decode bytes as UTF-8.
   *
   * @param strict - Whether to reject the bytes that are not valid UTF-8.
   */
  export function decode(bytes: Uint8Array, path: string, strict: boolean): string {
    if (!strict) {
      return decoder.decode(bytes);
    }
    try {
      return strictDecoder.decode(bytes);
    } catch {
      throw notUtf8Error(path);
    }
  }

  /**
   * Encode bytes as a base64 string.
   */
  export function encodeBase64(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  }

  /**
   * The URL of a file served with the site.
   */
  export function fileUrl(path: string): string {
    return URLExt.join(PageConfig.getBaseUrl(), 'files', URLExt.encodeParts(path));
  }
}
