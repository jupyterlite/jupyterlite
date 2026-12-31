// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { PageConfig, URLExt } from '@jupyterlab/coreutils';

import type { Contents, Drive } from '@jupyterlab/services';
import { ContentProviderRegistry, ServerConnection } from '@jupyterlab/services';

import type { INotebookContent } from '@jupyterlab/nbformat';

import { PathExt } from '@jupyterlab/coreutils';

import { PromiseDelegate } from '@lumino/coreutils';

import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import { FILE, MIME } from './tokens';

import type localforage from 'localforage';
import { notFoundError, notUtf8Error } from './tools';

type IModel = Contents.IModel;

/**
 * The name of the local storage.
 */
const DEFAULT_STORAGE_NAME = 'JupyterLite Storage';

/**
 * The name of the drive.
 */
export const DRIVE_NAME = 'BrowserStorage';

/**
 * The number of checkpoints to save.
 */
const N_CHECKPOINTS = 5;

/**
 * The key of the last modified time of the root folder, in the counters storage.
 */
const ROOT_LAST_MODIFIED = 'rootLastModified';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

/**
 * Decode the base64 content of a model as UTF-8.
 *
 * Like Jupyter Server, reject binary data: a lossy decode would show garbled
 * text, and saving it back would corrupt the file.
 */
function decodeBase64(model: Contents.IModel): string {
  const bytes = Uint8Array.from(atob(model.content), (c) => c.charCodeAt(0));
  try {
    return strictDecoder.decode(bytes);
  } catch {
    throw notUtf8Error(model.path);
  }
}

/**
 * Converts a contents model into JSON
 *
 * @param model the model to convert
 * @returns the converted model
 */
function convertToJSON(model: Contents.IModel): Contents.IModel {
  switch (model.format) {
    case 'json': {
      return model;
    }
    case 'text': {
      return {
        ...model,
        content: JSON.parse(model.content),
        format: 'json',
      };
    }
    case 'base64': {
      return {
        ...model,
        content: JSON.parse(decodeBase64(model)),
        format: 'json',
      };
    }
  }

  throw new Error(`Invalid format ${model.format}`);
}

/**
 * Converts a contents model into Text
 *
 * @param model the model to convert
 * @returns the converted model
 */
function convertToText(model: Contents.IModel): Contents.IModel {
  switch (model.format) {
    case 'json': {
      return {
        ...model,
        content: JSON.stringify(model.content),
        format: 'text',
      };
    }
    case 'text': {
      return model;
    }
    case 'base64': {
      return {
        ...model,
        content: decodeBase64(model),
        format: 'text',
      };
    }
  }

  throw new Error(`Invalid format ${model.format}`);
}

/**
 * Converts a contents model into Base64
 *
 * @param model the model to convert
 * @returns the converted model
 */
function convertToBase64(model: Contents.IModel): Contents.IModel {
  switch (model.format) {
    case 'json': {
      return {
        ...model,
        content: btoa(JSON.stringify(model.content)),
        format: 'base64',
      };
    }
    case 'text': {
      return {
        ...model,
        content: btoa(model.content),
        format: 'base64',
      };
    }
    case 'base64': {
      return model;
    }
  }

  throw new Error(`Invalid format ${model.format}`);
}

/**
 * A custom drive to store files in the browser storage.
 */
export class BrowserStorageDrive implements Contents.IDrive {
  /**
   * Construct a new localForage-powered contents provider
   */
  constructor(options: BrowserStorageDrive.IOptions) {
    this._localforage = options.localforage;
    this._storageName = options.storageName || DEFAULT_STORAGE_NAME;
    this._storageDrivers = options.storageDrivers || null;
    this._serverSettings = options.serverSettings ?? ServerConnection.makeSettings();
    if (options.defaultContentProvider) {
      this.contentProviderRegistry = new ContentProviderRegistry({
        defaultProvider: options.defaultContentProvider,
      });
    } else {
      this.contentProviderRegistry = new ContentProviderRegistry();
    }
    this._ready = new PromiseDelegate();
    this.initialize().catch(console.warn);
  }

  /**
   * Content provider registry.
   * @experimental
   */
  readonly contentProviderRegistry: ContentProviderRegistry;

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
    return DRIVE_NAME;
  }

  /**
   * The server settings of the drive.
   */
  get serverSettings(): ServerConnection.ISettings {
    return this._serverSettings;
  }

  /**
   * Signal emitted when a file operation takes place.
   */
  get fileChanged(): ISignal<Contents.IDrive, Contents.IChangedArgs> {
    return this._fileChanged;
  }

  /**
   * Get the download URL
   */
  async getDownloadUrl(path: string): Promise<string> {
    path = path.replace(/^\//, '');

    const storage = await this.storage;
    const localItem = (await storage.getItem(path)) as IModel | null;

    if (localItem && localItem.content !== null) {
      let blob: Blob;

      if (localItem.format === 'base64') {
        const binaryString = atob(localItem.content);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        blob = new Blob([bytes], { type: localItem.mimetype });
      } else if (localItem.format === 'json') {
        const content = JSON.stringify(localItem.content);
        blob = new Blob([content], { type: localItem.mimetype });
      } else {
        // text format
        blob = new Blob([localItem.content], { type: localItem.mimetype });
      }

      return URL.createObjectURL(blob);
    }

    // Fall back to server URL for server files
    const baseUrl = this.serverSettings.baseUrl;
    const url = URLExt.join(baseUrl, 'files', URLExt.encodeParts(path));
    return url;
  }

  /**
   * Finish any initialization after server has started and all extensions are applied.
   *
   * TODO: keep private?
   */
  async initialize() {
    await this.initStorage();
    this._ready.resolve(void 0);
  }

  /**
   * Initialize all storage instances
   */
  protected async initStorage(): Promise<void> {
    this._storage = this.createDefaultStorage();
    this._counters = this.createDefaultCounters();
    this._checkpoints = this.createDefaultCheckpoints();
  }

  /**
   * A promise that resolves once all storage is fully initialized.
   */
  get ready(): Promise<void> {
    return this._ready.promise;
  }

  /**
   * A lazy reference to the underlying storage.
   */
  protected get storage(): Promise<LocalForage> {
    return this.ready.then(() => this._storage as LocalForage);
  }

  /**
   * A lazy reference to the underlying counters.
   */
  protected get counters(): Promise<LocalForage> {
    return this.ready.then(() => this._counters as LocalForage);
  }

  /**
   * A lazy reference to the underlying checkpoints.
   */
  protected get checkpoints(): Promise<LocalForage> {
    return this.ready.then(() => this._checkpoints as LocalForage);
  }

  /**
   * Get default options for localForage instances
   */
  protected get defaultStorageOptions(): LocalForageOptions {
    const driver =
      this._storageDrivers && this._storageDrivers.length ? this._storageDrivers : null;
    return {
      version: 1,
      name: this._storageName,
      ...(driver ? { driver } : {}),
    };
  }

  /**
   * Initialize the default storage for contents.
   */
  protected createDefaultStorage(): LocalForage {
    return this._localforage.createInstance({
      description: 'Offline Storage for Notebooks and Files',
      storeName: 'files',
      ...this.defaultStorageOptions,
    });
  }

  /**
   * Initialize the default storage for counting file suffixes.
   */
  protected createDefaultCounters(): LocalForage {
    return this._localforage.createInstance({
      description: 'Store the current file suffix counters',
      storeName: 'counters',
      ...this.defaultStorageOptions,
    });
  }

  /**
   * Create the default checkpoint storage.
   */
  protected createDefaultCheckpoints(): LocalForage {
    return this._localforage.createInstance({
      description: 'Offline Storage for Checkpoints',
      storeName: 'checkpoints',
      ...this.defaultStorageOptions,
    });
  }

  /**
   * Clear all storage (files, counters, and checkpoints).
   *
   * @returns A promise which resolves when all storage is cleared.
   */
  async clearStorage(): Promise<void> {
    await Promise.all([
      (await this.storage).clear(),
      (await this.counters).clear(),
      (await this.checkpoints).clear(),
    ]);
  }

  /**
   * Create a new untitled file or directory in the specified directory path.
   *
   * @param options: The options used to create the file.
   *
   * @returns A promise which resolves with the created file content when the file is created.
   */
  async newUntitled(options?: Contents.ICreateOptions): Promise<IModel> {
    const path = options?.path ?? '';
    const type = options?.type ?? 'notebook';
    const created = new Date().toISOString();

    await this._ensureDirectoryExists(path);

    let name: string | undefined = undefined;

    let file: IModel;
    switch (type) {
      case 'directory': {
        const counter = await this._incrementCounter('directory');
        name = `Untitled Folder${counter || ''}`;
        file = {
          name,
          path: PathExt.join(path, name),
          last_modified: created,
          created,
          format: 'json',
          mimetype: '',
          content: null,
          size: 0,
          writable: true,
          type: 'directory',
        };
        break;
      }
      case 'notebook': {
        const counter = await this._incrementCounter('notebook');
        name = name || `Untitled${counter || ''}.ipynb`;
        file = {
          name,
          path: PathExt.join(path, name),
          last_modified: created,
          created,
          format: 'json',
          mimetype: MIME.JSON,
          content: Private.EMPTY_NB,
          size: encoder.encode(JSON.stringify(Private.EMPTY_NB)).length,
          writable: true,
          type: 'notebook',
        };
        break;
      }
      default: {
        let ext = options?.ext;
        if (ext && !ext.startsWith('.')) {
          ext = `.${ext}`;
        }
        const counter = await this._incrementCounter('file');
        const mimetype = ext
          ? FILE.getType(ext) || MIME.OCTET_STREAM
          : MIME.OCTET_STREAM;

        let format: Contents.FileFormat;
        if (!ext) {
          format = 'base64';
          ext = '';
        } else if (FILE.hasFormat(ext, 'text') || mimetype.indexOf('text') !== -1) {
          format = 'text';
        } else if (ext.indexOf('json') !== -1 || ext.indexOf('ipynb') !== -1) {
          format = 'json';
        } else {
          format = 'base64';
        }

        name = name || `untitled${counter || ''}${ext}`;
        file = {
          name,
          path: PathExt.join(path, name),
          last_modified: created,
          created,
          format,
          mimetype,
          content: '',
          size: 0,
          writable: true,
          type: 'file',
        };
        break;
      }
    }

    const key = file.path;
    await (await this.storage).setItem(key, file);
    await this._touchDirectory(PathExt.dirname(key));
    this._fileChanged.emit({
      type: 'new',
      oldValue: null,
      newValue: file,
    });
    return file;
  }

  /**
   * Copy a file into a given directory.
   *
   * @param path - The original file path.
   * @param toDir - The destination directory path.
   *
   * @returns A promise which resolves with the new contents model when the
   *  file is copied.
   *
   * #### Notes
   * The server will select the name of the copied file.
   */
  async copy(path: string, toDir: string): Promise<IModel> {
    let name = PathExt.basename(path);
    await this._ensureDirectoryExists(toDir);
    toDir = toDir === '' ? '' : `${PathExt.removeSlash(toDir)}/`;
    // TODO: better handle naming collisions with existing files
    while (
      await this.get(`${toDir}${name}`, { content: true })
        .then(() => true)
        .catch(() => false)
    ) {
      const ext = PathExt.extname(name);
      const base = name.replace(ext, '');
      name = `${base} (copy)${ext}`;
    }
    const toPath = `${toDir}${name}`;
    let item = await this.get(path, { content: true }).catch(() => null);
    if (!item) {
      throw Error(`Could not find file with path ${path}`);
    }
    item = {
      ...item,
      name,
      path: toPath,
    };
    await (await this.storage).setItem(toPath, item);
    await this._touchDirectory(PathExt.dirname(toPath));

    this._fileChanged.emit({
      type: 'new',
      oldValue: null,
      newValue: item,
    });

    return item;
  }

  /**
   * Get a file or directory.
   *
   * @param path: The path to the file.
   * @param options: The options used to fetch the file.
   *
   * @returns A promise which resolves with the file content.
   */
  async get(path: string, options?: Contents.IFetchOptions): Promise<IModel> {
    const contentProvider = this.contentProviderRegistry.getProvider(
      options?.contentProviderId,
    );

    // If a content provider is assigned, use the content provider's get
    if (contentProvider) {
      return contentProvider.get(path, options);
    }

    // Otherwise fallback to our default drive implementation
    // remove leading slash
    path = path.replace(/^\//, '');

    if (path === '') {
      const folder = await this._getFolder(path);
      if (folder === null) {
        throw notFoundError(path);
      }
      return folder;
    }

    const storage = await this.storage;
    const item = await storage.getItem(path);
    const serverItem = await this._getServerContents(path, options);

    let model = (item || serverItem) as IModel | null;

    if (!model) {
      throw notFoundError(path);
    }

    if (options?.content) {
      // Fix model format if the requested format does not match
      const requestedFormat = options?.format;
      if (requestedFormat && model.format !== requestedFormat) {
        switch (requestedFormat) {
          case 'json': {
            model = convertToJSON(model);
            break;
          }
          case 'text': {
            model = convertToText(model);
            break;
          }
          case 'base64': {
            model = convertToBase64(model);
            break;
          }
        }
      }
    } else {
      return {
        ...model,
        size: model.size ?? 0,
        format: options?.format ?? model.format,
        content: null,
      };
    }

    // for directories, find all files with the path as the prefix
    if (model.type === 'directory') {
      const contentMap = new Map<string, IModel>();
      await storage.iterate<IModel, void>((file, key) => {
        // use an additional slash to not include the directory itself
        if (key === `${path}/${file.name}`) {
          contentMap.set(file.name, file);
        }
      });

      const serverContents: IModel[] = serverItem
        ? serverItem.content
        : Array.from((await this._getServerDirectory(path)).values());
      for (const file of serverContents) {
        if (!contentMap.has(file.name)) {
          contentMap.set(file.name, file);
        }
      }

      const content = [...contentMap.values()];

      return {
        name: PathExt.basename(path),
        path,
        last_modified: model.last_modified,
        created: model.created,
        format: 'json',
        mimetype: MIME.JSON,
        content,
        size: 0,
        writable: true,
        type: 'directory',
      };
    }
    return model;
  }

  /**
   * Rename a file or directory.
   *
   * @param oldLocalPath - The original file path.
   * @param newLocalPath - The new file path.
   *
   * @returns A promise which resolves with the new file content model when the file is renamed.
   */
  async rename(oldLocalPath: string, newLocalPath: string): Promise<IModel> {
    return this._rename(oldLocalPath, newLocalPath, true);
  }

  /**
   * Rename a file or directory, and its children.
   *
   * @param touchParents - Whether to update the last modified time of the old and
   * new parent directories, `false` for the children of a renamed directory.
   */
  private async _rename(
    oldLocalPath: string,
    newLocalPath: string,
    touchParents: boolean,
  ): Promise<IModel> {
    const file = await this.get(oldLocalPath, { content: true }).catch(() => null);
    if (!file) {
      throw Error(`Could not find file with path ${oldLocalPath}`);
    }
    await this._ensureParentDirectoryExists(newLocalPath);
    const modified = new Date().toISOString();
    const name = PathExt.basename(newLocalPath);
    const newFile = {
      ...file,
      name,
      path: newLocalPath,
      last_modified: modified,
    };
    const storage = await this.storage;
    await storage.setItem(newLocalPath, newFile);
    // remove the old file
    await storage.removeItem(oldLocalPath);
    // remove the corresponding checkpoint
    await (await this.checkpoints).removeItem(oldLocalPath);
    // if a directory, recurse through all children
    if (file.type === 'directory') {
      let child: IModel;
      for (child of file.content) {
        await this._rename(
          URLExt.join(oldLocalPath, child.name),
          URLExt.join(newLocalPath, child.name),
          false,
        );
      }
    }
    if (touchParents) {
      const oldParent = PathExt.dirname(oldLocalPath);
      const newParent = PathExt.dirname(newLocalPath);
      await this._touchDirectory(newParent);
      if (oldParent !== newParent) {
        await this._touchDirectory(oldParent);
      }
    }

    this._fileChanged.emit({
      type: 'rename',
      oldValue: { path: oldLocalPath },
      newValue: newFile,
    });

    return newFile;
  }

  /**
   * Save a file.
   *
   * @param path - The desired file path.
   * @param options - Optional overrides to the model.
   *
   * @returns A promise which resolves with the file content model when the file is saved.
   */
  async save(
    path: string,
    options: Partial<Contents.IModel> & Contents.IContentProvisionOptions = {},
  ): Promise<IModel> {
    const contentProvider = this.contentProviderRegistry.getProvider(
      options?.contentProviderId,
    );

    let item: IModel | null = null;

    // If a content provider is assigned, use the content provider's save
    if (contentProvider) {
      item = await contentProvider.save(path, options);

      this._fileChanged.emit({
        type: 'save',
        oldValue: null,
        newValue: item,
      });

      return item;
    }

    // Otherwise fallback to our default drive implementation
    await this._ensureParentDirectoryExists(path);

    // process the file if coming from an upload
    const name = options.name ? options.name : PathExt.basename(path) ?? undefined;
    const ext = name ? PathExt.extname(name) ?? undefined : undefined;
    const mimetype = ext ? FILE.getType(ext) || MIME.OCTET_STREAM : MIME.OCTET_STREAM;
    const chunk = options.chunk;

    // retrieve the content if it is a later chunk or the last one
    // the new content will then be appended to the existing one
    const appendChunk = chunk ? chunk > 1 || chunk === -1 : false;
    item = await this.get(path, { content: appendChunk }).catch(() => null);
    const isNew = !item;

    const now = new Date().toISOString();

    let type = options.type || 'file';

    // The Contents API treats Notebooks as a special case.
    if (ext && ext.toLowerCase() === '.ipynb') {
      type = 'notebook';
    }

    const format = options?.format || 'base64';
    const content = options?.content || '';

    // keep a reference to the original content
    const originalContent = item?.content;

    if (item) {
      item = {
        ...item,
        last_modified: now,
        format,
        mimetype,
        content,
        writable: true,
        type,
      };
    } else {
      item = {
        name,
        path,
        last_modified: now,
        created: now,
        format,
        mimetype,
        content,
        writable: true,
        type,
      };
    }

    // Handle multichunks uploads
    if (chunk) {
      const lastChunk = chunk === -1;

      const contentBinaryString = this._handleUploadChunk(
        content,
        originalContent,
        appendChunk,
      );

      if (item.format === 'json') {
        const content = lastChunk
          ? JSON.parse(decoder.decode(this._binaryStringToBytes(contentBinaryString)))
          : contentBinaryString;
        item = {
          ...item,
          content,
          size: contentBinaryString.length,
        };
      } else if (item.format === 'text') {
        const content = lastChunk
          ? decoder.decode(this._binaryStringToBytes(contentBinaryString))
          : contentBinaryString;
        item = {
          ...item,
          content,
          size: contentBinaryString.length,
        };
      } else {
        // item.format is base64
        const content = lastChunk ? btoa(contentBinaryString) : contentBinaryString;
        item = {
          ...item,
          content,
          size: contentBinaryString.length,
        };
      }
    }

    // fixup content sizes if necessary
    if (item.content) {
      switch (item.format) {
        case 'json': {
          item = { ...item, size: encoder.encode(JSON.stringify(item.content)).length };
          break;
        }
        case 'text': {
          item = { ...item, size: encoder.encode(item.content).length };
          break;
        }
        case 'base64': {
          const padding = (item.content.match(/=+$/) || [''])[0].length;
          item = { ...item, size: (item.content.length * 3) / 4 - padding };
          break;
        }
        default: {
          item = { ...item, size: 0 };
          break;
        }
      }
    } else {
      item = { ...item, size: 0 };
    }

    await (await this.storage).setItem(path, item);
    if (isNew) {
      await this._touchDirectory(PathExt.dirname(path));
    }

    this._fileChanged.emit({
      type: 'save',
      oldValue: null,
      newValue: item,
    });

    return item;
  }

  /**
   * Delete a file from browser storage.
   *
   * Has no effect on server-backed files, which will re-appear with their
   * original timestamp.
   *
   * @param path - The path to the file.
   */
  async delete(path: string): Promise<void> {
    const slashed = `${path}/`;
    const toDelete = (await (await this.storage).keys()).filter(
      (key) => key === path || key.startsWith(slashed),
    );
    await Promise.all(toDelete.map(this.forgetPath, this));
    if (toDelete.length > 0) {
      await this._touchDirectory(PathExt.dirname(path));
    }
    this._fileChanged.emit({
      type: 'delete',
      oldValue: { path },
      newValue: null,
    });
  }

  /**
   * Remove the localForage and checkpoints for a path.
   *
   * @param path - The path to the file
   */
  protected async forgetPath(path: string): Promise<void> {
    await Promise.all([
      (await this.storage).removeItem(path),
      (await this.checkpoints).removeItem(path),
    ]);
  }

  /**
   * Create a checkpoint for a file.
   *
   * @param path - The path of the file.
   *
   * @returns A promise which resolves with the new checkpoint model when the
   *   checkpoint is created.
   */
  async createCheckpoint(path: string): Promise<Contents.ICheckpointModel> {
    const checkpoints = await this.checkpoints;
    const item = await this.get(path, { content: true }).catch(() => null);
    if (!item) {
      throw Error(`Could not find file with path ${path}`);
    }
    const copies = (((await checkpoints.getItem(path)) as IModel[]) ?? []).filter(
      Boolean,
    );
    copies.push(item);
    // keep only a certain amount of checkpoints per file
    if (copies.length > N_CHECKPOINTS) {
      copies.splice(0, copies.length - N_CHECKPOINTS);
    }
    await checkpoints.setItem(path, copies);
    const id = `${copies.length - 1}`;
    return { id, last_modified: (item as IModel).last_modified };
  }

  /**
   * List available checkpoints for a file.
   *
   * @param path - The path of the file.
   *
   * @returns A promise which resolves with a list of checkpoint models for
   *    the file.
   */
  async listCheckpoints(path: string): Promise<Contents.ICheckpointModel[]> {
    const copies: IModel[] = (await (await this.checkpoints).getItem(path)) || [];
    return copies.filter(Boolean).map(this.normalizeCheckpoint, this);
  }

  protected normalizeCheckpoint(model: IModel, id: number): Contents.ICheckpointModel {
    return { id: id.toString(), last_modified: model.last_modified };
  }

  /**
   * Restore a file to a known checkpoint state.
   *
   * @param path - The path of the file.
   * @param checkpointID - The id of the checkpoint to restore.
   *
   * @returns A promise which resolves when the checkpoint is restored.
   */
  async restoreCheckpoint(path: string, checkpointID: string): Promise<void> {
    const copies = ((await (await this.checkpoints).getItem(path)) || []) as IModel[];
    const id = parseInt(checkpointID);
    const item = copies[id];
    await (await this.storage).setItem(path, item);
  }

  /**
   * Delete a checkpoint for a file.
   *
   * @param path - The path of the file.
   * @param checkpointID - The id of the checkpoint to delete.
   *
   * @returns A promise which resolves when the checkpoint is deleted.
   */
  async deleteCheckpoint(path: string, checkpointID: string): Promise<void> {
    const copies = ((await (await this.checkpoints).getItem(path)) || []) as IModel[];
    const id = parseInt(checkpointID);
    copies.splice(id, 1);
    await (await this.checkpoints).setItem(path, copies);
  }

  /**
   * Handle an upload chunk for a file.
   * each chunk is base64 encoded, so we need to decode it and append it to the
   * original content.
   * @param newContent the new content to process, base64 encoded
   * @param originalContent the original content, must be null or a binary string if chunked is true
   * @param appendChunk whether the chunk should be appended to the originalContent
   *
   *
   * @returns the decoded binary string, appended to the original content if requested
   * /
   */
  private _handleUploadChunk(
    newContent: string,
    originalContent: any,
    appendChunk: boolean,
  ): string {
    const newContentBinaryString = atob(newContent);
    const contentBinaryString = appendChunk
      ? originalContent + newContentBinaryString
      : newContentBinaryString;
    return contentBinaryString;
  }

  /**
   * Convert a binary string to an Uint8Array
   * @param binaryString the binary string
   * @returns the bytes of the binary string
   */
  private _binaryStringToBytes(binaryString: string): Uint8Array {
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  }

  /**
   * retrieve the contents for this path from the union of local storage and
   * `api/contents/{path}/all.json`.
   *
   * @param path - The contents path to retrieve
   *
   * @returns A promise which resolves with a Map of contents, keyed by local file name
   */
  private async _getFolder(path: string): Promise<IModel | null> {
    const content = new Map<string, IModel>();
    const storage = await this.storage;
    await storage.iterate<IModel, void>((file, key) => {
      if (key.includes('/')) {
        return;
      }
      content.set(file.path, file);
    });

    // layer in contents that don't have local overwrites
    for (const file of (await this._getServerDirectory(path)).values()) {
      if (!content.has(file.path)) {
        content.set(file.path, file);
      }
    }

    if (path && content.size === 0) {
      return null;
    }

    const lastModified = (await (await this.counters).getItem(ROOT_LAST_MODIFIED)) ?? 0;

    return {
      name: '',
      path,
      last_modified: new Date(lastModified as number).toISOString(),
      created: new Date(0).toISOString(),
      format: 'json',
      mimetype: MIME.JSON,
      content: Array.from(content.values()),
      size: 0,
      writable: true,
      type: 'directory',
    };
  }

  /**
   * Attempt to recover the model from `{:path}/__all__.json` file, fall back to
   * deriving the model (including content) off the file in `/files/`. Otherwise
   * return `null`.
   */
  private async _getServerContents(
    path: string,
    options?: Contents.IFetchOptions,
  ): Promise<IModel | null> {
    const name = PathExt.basename(path);
    const parentContents = await this._getServerDirectory(URLExt.join(path, '..'));
    let model = parentContents.get(name);
    if (!model) {
      return null;
    }
    model = model || {
      name,
      path,
      last_modified: new Date(0).toISOString(),
      created: new Date(0).toISOString(),
      format: 'text',
      mimetype: MIME.PLAIN_TEXT,
      type: 'file',
      writable: true,
      size: 0,
      content: '',
    };

    if (options?.content) {
      if (model.type === 'directory') {
        const serverContents = await this._getServerDirectory(path);
        model = { ...model, content: Array.from(serverContents.values()) };
      } else {
        const fileUrl = URLExt.join(
          PageConfig.getBaseUrl(),
          'files',
          URLExt.encodeParts(path),
        );
        const response = await fetch(fileUrl);
        if (!response.ok) {
          return null;
        }
        const mimetype = model.mimetype || response.headers.get('Content-Type');
        const ext = PathExt.extname(name);

        if (
          model.type === 'notebook' ||
          FILE.hasFormat(ext, 'json') ||
          mimetype?.indexOf('json') !== -1 ||
          path.match(/\.(ipynb|[^/]*json[^/]*)$/)
        ) {
          const contentText = await response.text();
          model = {
            ...model,
            content: JSON.parse(contentText),
            format: 'json',
            mimetype: model.mimetype || MIME.JSON,
            size: encoder.encode(contentText).length,
          };
        } else if (FILE.hasFormat(ext, 'text') || mimetype.indexOf('text') !== -1) {
          const contentText = await response.text();
          model = {
            ...model,
            content: contentText,
            format: 'text',
            mimetype: mimetype || MIME.PLAIN_TEXT,
            size: encoder.encode(contentText).length,
          };
        } else {
          const contentBuffer = await response.arrayBuffer();
          const contentBytes = new Uint8Array(contentBuffer);
          model = {
            ...model,
            content: btoa(contentBytes.reduce(this.reduceBytesToString, '')),
            format: 'base64',
            mimetype: mimetype || MIME.OCTET_STREAM,
            size: contentBytes.length,
          };
        }
      }
    }

    return model;
  }

  /**
   * A reducer for turning arbitrary binary into a string
   */
  protected reduceBytesToString = (data: string, byte: number): string => {
    return data + String.fromCharCode(byte);
  };

  /**
   * retrieve the contents for this path from the contents index file in the appropriate
   * folder.
   *
   * @param newLocalPath - The new file path.
   *
   * @returns A promise which resolves with a Map of contents, keyed by local file name
   */
  private async _getServerDirectory(path: string): Promise<Map<string, IModel>> {
    const content = this._serverContents.get(path) || new Map();

    if (!this._serverContents.has(path)) {
      // Check if contents are indexed by looking for the filename in PageConfig
      const contentsAllJsonFile = PageConfig.getOption('contentsAllJsonFile');
      if (!contentsAllJsonFile) {
        this._serverContents.set(path, content);
        return content;
      }

      const apiURL = URLExt.join(
        PageConfig.getBaseUrl(),
        'api/contents',
        URLExt.encodeParts(path),
        contentsAllJsonFile,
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
      this._serverContents.set(path, content);
    }

    return content;
  }

  /**
   * Ensure that a directory path exists before creating children in it.
   */
  private async _ensureDirectoryExists(path: string): Promise<void> {
    if (!path) {
      return;
    }

    const model = await this.get(path).catch(() => null);
    if (!model || model.type !== 'directory') {
      throw Error(`Directory does not exist: ${path}`);
    }
  }

  /**
   * Ensure that the parent directory for a path exists.
   */
  private async _ensureParentDirectoryExists(path: string): Promise<void> {
    await this._ensureDirectoryExists(PathExt.dirname(path));
  }

  /**
   * Update the last modified time of a directory, after an entry was added,
   * removed or renamed in it.
   *
   * A directory that only exists on the server gets a record in the storage.
   */
  private async _touchDirectory(path: string): Promise<void> {
    if (!path) {
      // the root has no record in the storage: it would be listed as a file
      await (await this.counters).setItem(ROOT_LAST_MODIFIED, Date.now());
      return;
    }

    const model = await this.get(path).catch(() => null);
    if (model?.type === 'directory') {
      const now = new Date().toISOString();
      await (await this.storage).setItem(path, { ...model, last_modified: now });
    }
  }

  /**
   * Increment the counter for a given file type.
   * Used to avoid collisions when creating new untitled files.
   *
   * @param type The file type to increment the counter for.
   */
  private async _incrementCounter(type: Contents.ContentType): Promise<number> {
    const counters = await this.counters;
    const current = ((await counters.getItem(type)) as number) ?? -1;
    const counter = current + 1;
    await counters.setItem(type, counter);
    return counter;
  }

  private _serverContents = new Map<string, Map<string, IModel>>();
  private _isDisposed = false;
  private _fileChanged = new Signal<Contents.IDrive, Contents.IChangedArgs>(this);
  private _storageName: string = DEFAULT_STORAGE_NAME;
  private _storageDrivers: string[] | null = null;
  private _ready: PromiseDelegate<void>;
  private _storage: LocalForage | undefined;
  private _counters: LocalForage | undefined;
  private _checkpoints: LocalForage | undefined;
  private _localforage: typeof localforage;
  private _serverSettings: ServerConnection.ISettings;
}

/**
 * A namespace for contents information.
 */
export namespace BrowserStorageDrive {
  /**
   * The options used to create a BrowserStorageDrive.
   */
  export interface IOptions extends Drive.IOptions {
    /**
     * The name of the storage instance on e.g. IndexedDB, localStorage
     */
    storageName?: string | null;

    /**
     * The drivers to use for storage.
     */
    storageDrivers?: string[] | null;

    /**
     * The localForage instance to use.
     */
    localforage: typeof localforage;
  }
}

/**
 * A namespace for private data.
 */
namespace Private {
  /**
   * The content for an empty notebook.
   */
  export const EMPTY_NB: INotebookContent = {
    metadata: {
      orig_nbformat: 4,
    },
    nbformat_minor: 5,
    nbformat: 4,
    cells: [],
  };
}
