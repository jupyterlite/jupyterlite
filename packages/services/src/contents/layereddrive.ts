// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { PathExt } from '@jupyterlab/coreutils';

import type { Contents, Drive, ServerConnection } from '@jupyterlab/services';
import { ContentProviderRegistry } from '@jupyterlab/services';

import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import { conflictError, notFoundError } from './tools';

type IModel = Contents.IModel;

/**
 * The identifier of the checkpoint that stands for the read-only version of a
 * file.
 */
const READ_ONLY_CHECKPOINT = 'read-only';

/**
 * A drive that shows a writable drive on top of a read-only drive.
 *
 * An item of the writable drive hides the read-only item at the same path, and
 * all changes go to the writable drive. A read-only item never changes: when
 * the writable item is deleted or renamed, the read-only item is visible again.
 *
 * The two drives must reject with a 404 response error for a missing path.
 */
export class LayeredDrive implements Contents.IDrive {
  /**
   * Construct a new layered drive.
   */
  constructor(options: LayeredDrive.IOptions) {
    this.writableDrive = options.writableDrive;
    this.readOnlyDrive = options.readOnlyDrive;
    this._name = options.name ?? this.writableDrive.name;
    this._serverSettings = options.serverSettings ?? this.writableDrive.serverSettings;
    if (options.defaultContentProvider) {
      this.contentProviderRegistry = new ContentProviderRegistry({
        defaultProvider: options.defaultContentProvider,
      });
    } else {
      this.contentProviderRegistry = new ContentProviderRegistry();
    }
    this.writableDrive.fileChanged.connect(this._onFileChanged, this);
  }

  /**
   * The drive that receives all changes.
   */
  readonly writableDrive: Contents.IDrive;

  /**
   * The drive that provides the items the writable drive does not have.
   */
  readonly readOnlyDrive: Contents.IDrive;

  /**
   * Content provider registry.
   * @experimental
   */
  readonly contentProviderRegistry: ContentProviderRegistry;

  /**
   * Dispose the drive. The two layers are not disposed.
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
    return this._name;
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
   * Get a file or directory.
   *
   * The content of a directory is the union of the two layers.
   */
  async get(path: string, options?: Contents.IFetchOptions): Promise<IModel> {
    const contentProvider = this.contentProviderRegistry.getProvider(
      options?.contentProviderId,
    );
    if (contentProvider) {
      return contentProvider.get(path, options);
    }

    path = path.replace(/^\//, '');

    const writable = await Private.find(this.writableDrive, path, options);
    const isListing = options?.content && writable?.type === 'directory';
    if (writable && !isListing) {
      return writable;
    }

    const readOnly = await Private.find(this.readOnlyDrive, path, options);
    if (!writable) {
      if (!readOnly) {
        throw notFoundError(path);
      }
      return readOnly;
    }
    if (readOnly?.type !== 'directory') {
      return writable;
    }

    const names = new Set((writable.content as IModel[]).map((item) => item.name));
    return {
      ...writable,
      last_modified:
        writable.last_modified > readOnly.last_modified
          ? writable.last_modified
          : readOnly.last_modified,
      content: [
        ...writable.content,
        ...(readOnly.content as IModel[]).filter((item) => !names.has(item.name)),
      ],
    };
  }

  /**
   * Get the download URL of a file.
   */
  async getDownloadUrl(path: string): Promise<string> {
    path = path.replace(/^\//, '');
    const drive = (await Private.find(this.writableDrive, path))
      ? this.writableDrive
      : this.readOnlyDrive;
    return drive.getDownloadUrl(path);
  }

  /**
   * Create a new untitled file or directory in the writable drive.
   */
  async newUntitled(options?: Contents.ICreateOptions): Promise<IModel> {
    await this._ensureDirectory(options?.path ?? '');
    return this.writableDrive.newUntitled(options);
  }

  /**
   * Delete a file or directory from the writable drive.
   *
   * A read-only item stays, or shows again if the writable drive hid it.
   */
  async delete(path: string): Promise<void> {
    if (await Private.find(this.writableDrive, path)) {
      return this.writableDrive.delete(path);
    }
    this._fileChanged.emit({ type: 'delete', oldValue: { path }, newValue: null });
  }

  /**
   * Rename a file or directory.
   *
   * The read-only items are copied to the new path, and stay at the old path.
   * A file replaces the file at the new path, as the kernel file systems
   * expect, and a writable directory hides a read-only file. Other items at
   * the new path reject with a 409 error, as in Jupyter Server.
   */
  async rename(oldPath: string, newPath: string): Promise<IModel> {
    const writable = await Private.find(this.writableDrive, oldPath);
    const source = writable ?? (await Private.find(this.readOnlyDrive, oldPath));
    if (!source) {
      throw notFoundError(oldPath);
    }
    const writableTarget = await Private.find(this.writableDrive, newPath);
    const target = writableTarget ?? (await Private.find(this.readOnlyDrive, newPath));
    if (target && (target.type === 'directory' || source.type === 'directory')) {
      // JupyterLab overwrites a file with a directory after it deletes the
      // file, and a read-only file stays
      const hidesReadOnlyFile =
        writable && !writableTarget && target.type !== 'directory';
      if (!hidesReadOnlyFile) {
        throw conflictError(newPath);
      }
    }
    await this._ensureDirectory(PathExt.dirname(newPath));

    if (writable) {
      const renamed = await this.writableDrive.rename(oldPath, newPath);
      await this._copyReadOnly(oldPath, newPath);
      return renamed;
    }
    const copied =
      source.type === 'directory'
        ? await this._copyReadOnly(oldPath, newPath)
        : await this.writableDrive.save(
            newPath,
            Private.saveOptions(
              await this.readOnlyDrive.get(oldPath, { content: true }),
            ),
          );
    this._fileChanged.emit({
      type: 'rename',
      oldValue: { path: oldPath },
      newValue: copied,
    });
    return copied!;
  }

  /**
   * Save a file in the writable drive.
   */
  async save(
    path: string,
    options: Partial<IModel> & Contents.IContentProvisionOptions = {},
  ): Promise<IModel> {
    const contentProvider = this.contentProviderRegistry.getProvider(
      options?.contentProviderId,
    );
    if (contentProvider) {
      const model = await contentProvider.save(path, options);
      this._fileChanged.emit({ type: 'save', oldValue: null, newValue: model });
      return model;
    }

    await this._ensureDirectory(PathExt.dirname(path));
    return this.writableDrive.save(path, options);
  }

  /**
   * Copy a file or directory into a directory of the writable drive.
   */
  async copy(path: string, toDir: string): Promise<IModel> {
    await this._ensureDirectory(toDir);

    const directory = toDir === '' ? '' : `${PathExt.removeSlash(toDir)}/`;
    let name = PathExt.basename(path);
    while (await this._find(`${directory}${name}`)) {
      const ext = PathExt.extname(name);
      name = `${name.slice(0, name.length - ext.length)} (copy)${ext}`;
    }

    const model = await this._copy(path, `${directory}${name}`);
    this._fileChanged.emit({ type: 'new', oldValue: null, newValue: model });
    return model;
  }

  /**
   * Create a checkpoint for a file.
   *
   * A file that is only in the read-only drive is its own checkpoint.
   */
  async createCheckpoint(path: string): Promise<Contents.ICheckpointModel> {
    if (await Private.find(this.writableDrive, path)) {
      return this.writableDrive.createCheckpoint(path);
    }
    const readOnly = await this.readOnlyDrive.get(path);
    return { id: READ_ONLY_CHECKPOINT, last_modified: readOnly.last_modified };
  }

  /**
   * List the checkpoints for a file, from the oldest to the newest.
   *
   * The read-only version of a file is its oldest checkpoint.
   */
  async listCheckpoints(path: string): Promise<Contents.ICheckpointModel[]> {
    const checkpoints = await this.writableDrive.listCheckpoints(path);
    const readOnly = await Private.find(this.readOnlyDrive, path);
    if (!readOnly || readOnly.type === 'directory') {
      return checkpoints;
    }
    return [
      { id: READ_ONLY_CHECKPOINT, last_modified: readOnly.last_modified },
      ...checkpoints,
    ];
  }

  /**
   * Restore a file to a checkpoint.
   */
  async restoreCheckpoint(path: string, checkpointID: string): Promise<void> {
    if (checkpointID !== READ_ONLY_CHECKPOINT) {
      return this.writableDrive.restoreCheckpoint(path, checkpointID);
    }
    if (await Private.find(this.writableDrive, path)) {
      const readOnly = await this.readOnlyDrive.get(path, { content: true });
      await this.writableDrive.save(path, Private.saveOptions(readOnly));
    }
  }

  /**
   * Delete a checkpoint for a file.
   */
  async deleteCheckpoint(path: string, checkpointID: string): Promise<void> {
    if (checkpointID !== READ_ONLY_CHECKPOINT) {
      return this.writableDrive.deleteCheckpoint(path, checkpointID);
    }
  }

  /**
   * Get the item at the path from the top layer that has one.
   */
  private async _find(path: string): Promise<IModel | null> {
    return (
      (await Private.find(this.writableDrive, path)) ??
      (await Private.find(this.readOnlyDrive, path))
    );
  }

  /**
   * Copy a file or directory of the layered contents to a path of the writable
   * drive.
   */
  private async _copy(fromPath: string, toPath: string): Promise<IModel> {
    const item = await this.get(fromPath, { content: true });
    if (item.type !== 'directory') {
      return this.writableDrive.save(toPath, Private.saveOptions(item));
    }
    const directory = await this.writableDrive.save(toPath, { type: 'directory' });
    for (const child of item.content as IModel[]) {
      await this._copy(
        PathExt.join(fromPath, child.name),
        PathExt.join(toPath, child.name),
      );
    }
    return directory;
  }

  /**
   * Create a read-only directory in the writable drive, so that the writable
   * drive accepts new items in it.
   */
  private async _ensureDirectory(path: string): Promise<void> {
    if (!path || (await Private.find(this.writableDrive, path))) {
      return;
    }
    const readOnly = await Private.find(this.readOnlyDrive, path);
    // The writable drive reports a directory that is in none of the layers.
    if (readOnly?.type !== 'directory') {
      return;
    }
    await this._ensureDirectory(PathExt.dirname(path));
    // concurrent writes in the same directory can save its record twice
    this._directoryRecords.set(path, (this._directoryRecords.get(path) ?? 0) + 1);
    try {
      await this.writableDrive.save(path, { type: 'directory' });
    } finally {
      const count = this._directoryRecords.get(path)! - 1;
      if (count) {
        this._directoryRecords.set(path, count);
      } else {
        this._directoryRecords.delete(path);
      }
    }
  }

  /**
   * Copy a read-only file or directory to a path of the writable drive, except
   * for the items the writable drive already has.
   *
   * @returns The model at the new path, or `null` without a read-only item.
   */
  private async _copyReadOnly(
    fromPath: string,
    toPath: string,
  ): Promise<IModel | null> {
    const readOnly = await Private.find(this.readOnlyDrive, fromPath);
    if (!readOnly) {
      return null;
    }
    const writable = await Private.find(this.writableDrive, toPath);

    if (readOnly.type !== 'directory') {
      if (writable) {
        return writable;
      }
      const file = await this.readOnlyDrive.get(fromPath, { content: true });
      return this.writableDrive.save(toPath, Private.saveOptions(file));
    }

    if (writable && writable.type !== 'directory') {
      return writable;
    }
    const directory =
      writable ?? (await this.writableDrive.save(toPath, { type: 'directory' }));
    const { content } = await this.readOnlyDrive.get(fromPath, { content: true });
    for (const child of content as IModel[]) {
      await this._copyReadOnly(
        PathExt.join(fromPath, child.name),
        PathExt.join(toPath, child.name),
      );
    }
    return directory;
  }

  /**
   * Forward the changes of the writable drive.
   *
   * A record for a read-only directory is not a change: the directory already
   * exists. JupyterLab "Save As" opens the path of each other saved item.
   */
  private _onFileChanged(sender: Contents.IDrive, args: Contents.IChangedArgs): void {
    if (args.type === 'save' && this._directoryRecords.has(args.newValue?.path ?? '')) {
      return;
    }
    this._fileChanged.emit(args);
  }

  private _directoryRecords = new Map<string, number>();
  private _fileChanged = new Signal<Contents.IDrive, Contents.IChangedArgs>(this);
  private _isDisposed = false;
  private _name: string;
  private _serverSettings: ServerConnection.ISettings;
}

/**
 * A namespace for layered drive options.
 */
export namespace LayeredDrive {
  /**
   * The options used to create a layered drive.
   */
  export interface IOptions {
    /**
     * The drive that receives all changes.
     */
    writableDrive: Contents.IDrive;

    /**
     * The drive that provides the items the writable drive does not have.
     */
    readOnlyDrive: Contents.IDrive;

    /**
     * The name of the drive. The default is the name of the writable drive.
     */
    name?: string;

    /**
     * The server settings of the drive. The default is the settings of the
     * writable drive.
     */
    serverSettings?: ServerConnection.ISettings;

    /**
     * The default content provider.
     */
    defaultContentProvider?: Drive.IOptions['defaultContentProvider'];
  }
}

namespace Private {
  /**
   * Get a file or directory from a drive, or `null` if the drive does not have
   * it.
   */
  export async function find(
    drive: Contents.IDrive,
    path: string,
    options?: Contents.IFetchOptions,
  ): Promise<IModel | null> {
    try {
      return await drive.get(path, options);
    } catch (error) {
      if ((error as ServerConnection.ResponseError).response?.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * The options to save a copy of a file.
   */
  export function saveOptions(file: IModel): Partial<IModel> {
    const { type, format, mimetype, content } = file;
    return { type, format, mimetype, content };
  }
}
