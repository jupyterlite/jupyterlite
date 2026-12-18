// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { PageConfig, URLExt } from '@jupyterlab/coreutils';

import type { Contents } from '@jupyterlab/services';

import type { TDriveMethod, TDriveRequest } from '@jupyterlite/services';
import { DriveContentsProcessor } from '@jupyterlite/services';

import { PromiseDelegate, UUID } from '@lumino/coreutils';

import type { ISignal } from '@lumino/signaling';
import { Signal } from '@lumino/signaling';

import type { IServiceWorkerManager } from './tokens';
import { WORKER_NAME } from './tokens';

/**
 * The service-worker broadcast channel id
 */
export const SERVICE_WORKER_BROADCAST_CHANNEL_ID = '/sw-api.v1';

/**
 * The version of the app
 */
const VERSION = PageConfig.getOption('appVersion');

/**
 * Used to keep the service worker alive
 *
 * Must be under the base URL, otherwise the request falls outside of the scope of
 * the service worker and is never intercepted by it.
 */
const SW_PING_ENDPOINT = URLExt.join(
  PageConfig.getBaseUrl(),
  'api/service-worker-heartbeat',
);

/**
 * Time in milliseconds between heartbeat pings.
 */
const HEARTBEAT_MS = 20000;

/**
 * A class that manages the ServiceWorker registration and communication,
 * used for accessing the file system.
 */
export class ServiceWorkerManager implements IServiceWorkerManager {
  /**
   * Construct a new ServiceWorkerManager.
   */
  constructor(options: IServiceWorkerManager.IOptions) {
    const workerUrl =
      options.workerUrl ?? URLExt.join(PageConfig.getBaseUrl(), WORKER_NAME);
    const fullWorkerUrl = new URL(workerUrl, window.location.href);
    const enableCache = PageConfig.getOption('enableServiceWorkerCache') || 'false';
    fullWorkerUrl.searchParams.set('enableCache', enableCache);

    // Initialize broadcast channel related properties
    this._browsingContextId = UUID.uuid4();
    this._contents = options.contents;
    this._broadcastChannel = new BroadcastChannel(SERVICE_WORKER_BROADCAST_CHANNEL_ID);
    this._broadcastChannel.addEventListener('message', this._onBroadcastMessage);

    this._driveContentsProcessor = new DriveContentsProcessor({
      contentsManager: this._contents,
    });

    void this._initialize(fullWorkerUrl.href).catch(console.warn);
  }

  /**
   * A signal emitted when the registration changes.
   */
  get registrationChanged(): ISignal<
    IServiceWorkerManager,
    ServiceWorkerRegistration | null
  > {
    return this._registrationChanged;
  }

  /**
   * Whether the ServiceWorker is enabled or not.
   */
  get enabled(): boolean {
    return this._registration !== null;
  }

  /**
   * A unique id to identify the browsing context where the ServiceWorkerManager was instantiated.
   */
  get browsingContextId(): string {
    return this._browsingContextId;
  }

  /**
   * Whether the ServiceWorker is ready or not.
   */
  get ready(): Promise<void> {
    return this._ready.promise;
  }

  /**
   * Register a handler for stdin requests received via ServiceWorker.
   * @param pathnameSuffix URL pathname suffix to match such as "kernel" or "terminal".
   * @param stdinHandler
   */
  registerStdinHandler(
    pathnameSuffix: string,
    stdinHandler: IServiceWorkerManager.IStdinHandler,
  ): void {
    this._stdinHandlers.set(pathnameSuffix, stdinHandler);
  }

  /**
   * Register a handler for debugger requests received via ServiceWorker.
   * @param pathnameSuffix URL pathname suffix to match such as "kernel".
   * @param debuggerHandler
   */
  registerDebuggerHandler(
    pathnameSuffix: string,
    debuggerHandler: IServiceWorkerManager.IDebuggerHandler,
  ): void {
    this._debuggerHandlers.set(pathnameSuffix, debuggerHandler);
  }

  /**
   * Initialize the ServiceWorkerManager.
   */
  private async _initialize(workerUrl: string): Promise<void> {
    const { serviceWorker } = navigator;

    let registration: ServiceWorkerRegistration | null = null;

    if (!serviceWorker) {
      console.warn('ServiceWorkers not supported in this browser');
      return;
    } else if (serviceWorker.controller) {
      const scriptURL = serviceWorker.controller.scriptURL;
      await this._unregisterOldServiceWorkers(scriptURL);

      registration = (await serviceWorker.getRegistration(scriptURL)) || null;
      // eslint-disable-next-line no-console
      console.info('JupyterLite ServiceWorker was already registered');
    }

    if (!registration && serviceWorker) {
      try {
        // eslint-disable-next-line no-console
        console.info('Registering new JupyterLite ServiceWorker', workerUrl);
        registration = await serviceWorker.register(workerUrl);
        // eslint-disable-next-line no-console
        console.info('JupyterLite ServiceWorker was successfully registered');
      } catch (err: any) {
        console.warn(err);
        console.warn(
          `JupyterLite ServiceWorker registration unexpectedly failed: ${err}`,
        );
      }
    }

    this._setRegistration(registration);

    if (!registration) {
      this._ready.reject(void 0);
    } else {
      this._ready.resolve(void 0);
      setTimeout(this._pingServiceWorker.bind(this), HEARTBEAT_MS);
    }
  }

  /**
   * Unregister old service workers if the version has changed.
   */
  private async _unregisterOldServiceWorkers(scriptURL: string): Promise<void> {
    const versionKey = `${scriptURL}-version`;
    // Check if we have an installed version. If we do, compare it to the current version
    // and unregister all service workers if they are different.
    const installedVersion = localStorage.getItem(versionKey);

    if ((installedVersion && installedVersion !== VERSION) || !installedVersion) {
      // eslint-disable-next-line no-console
      console.info('New version, unregistering existing service workers.');
      const registrations = await navigator.serviceWorker.getRegistrations();

      await Promise.all(registrations.map((registration) => registration.unregister()));

      // eslint-disable-next-line no-console
      console.info('All existing service workers have been unregistered.');
    }

    localStorage.setItem(versionKey, VERSION);
  }

  /**
   * Ping the service worker to keep it alive.
   */
  private async _pingServiceWorker(): Promise<void> {
    const response = await fetch(SW_PING_ENDPOINT);
    const text = await response.text();
    if (text === 'ok') {
      setTimeout(this._pingServiceWorker.bind(this), HEARTBEAT_MS);
    } else {
      console.warn(
        `JupyterLite ServiceWorker heartbeat was not answered by ${SW_PING_ENDPOINT}, ` +
          'it may be terminated by the browser when idle',
      );
    }
  }

  /**
   * Set the registration and emit a signal.
   */
  private _setRegistration(registration: ServiceWorkerRegistration | null) {
    this._registration = registration;
    this._registrationChanged.emit(this._registration);
  }

  /**
   * Handle a message received on the BroadcastChannel
   *
   * Message data is `any` because it can either be a drive message of type `TDriveReqiest<T>`
   * or a stdin or debugger message of type `any` as ServiceWorkerManager passes it
   * through to the handler without understanding or altering it.
   */
  private _onBroadcastMessage = async (
    event: MessageEvent<{
      data: any;
      browsingContextId: string;
      requestId?: string;
      pathname: string;
    }>,
  ): Promise<void> => {
    const { data, browsingContextId, requestId, pathname } = event.data;

    if (browsingContextId !== this._browsingContextId) {
      // Message is not meant for us
      return;
    }

    if (pathname.includes('/api/stdin/')) {
      void this._onHandlerMessage(
        this._stdinHandlers,
        'stdin',
        pathname,
        data,
        requestId,
      );
    } else if (pathname.includes('/api/debugger/')) {
      void this._onHandlerMessage(
        this._debuggerHandlers,
        'debugger',
        pathname,
        data,
        requestId,
      );
    } else {
      this._onDriveMessage(data, requestId);
    }
  };

  private _onDriveMessage = async <T extends TDriveMethod>(
    data: TDriveRequest<T>,
    requestId?: string,
  ): Promise<void> => {
    const response = await this._driveContentsProcessor.processDriveRequest(data);
    // pass the browsingContextId and requestId along so the Service Worker can identify the request
    this._broadcastChannel.postMessage({
      response,
      browsingContextId: this._browsingContextId,
      requestId,
    });
  };

  private _onHandlerMessage = async (
    handlers: Map<string, (message: any) => Promise<any>>,
    kind: 'stdin' | 'debugger',
    pathname: string,
    data: any,
    requestId?: string,
  ): Promise<void> => {
    // Expecting pathname of the form '<optional something>/api/<kind>/<suffix>' from
    // which suffix is used to identify which handler to call.
    // `data: any` because ServiceWorkerManager accepts any data and passes it through
    // to the handler without understanding or altering it.
    const suffix = pathname.slice(pathname.lastIndexOf('/') + 1);
    const handler = handlers.get(suffix);
    let response: any;
    if (handler !== undefined) {
      try {
        response = await handler(data);
      } catch (err) {
        // The worker waits for a reply: give it an error rather than nothing.
        response = { error: `The ${kind} handler for '${pathname}' failed: ${err}` };
      }
    } else {
      // The worker waits for a reply: give it an error rather than nothing.
      response = { error: `No ${kind} handler registered for '${pathname}'` };
      console.warn(response.error);
    }
    // pass the browsingContextId and requestId along so the Service Worker can identify the request
    this._broadcastChannel.postMessage({
      response,
      browsingContextId: this._browsingContextId,
      requestId,
    });
  };

  private _registration: ServiceWorkerRegistration | null = null;
  private _registrationChanged = new Signal<this, ServiceWorkerRegistration | null>(
    this,
  );
  private _ready = new PromiseDelegate<void>();
  private _broadcastChannel: BroadcastChannel;
  private _browsingContextId: string;
  private _contents: Contents.IManager;
  private _driveContentsProcessor: DriveContentsProcessor;
  private _stdinHandlers = new Map<string, IServiceWorkerManager.IStdinHandler>();
  private _debuggerHandlers = new Map<string, IServiceWorkerManager.IDebuggerHandler>();
}
