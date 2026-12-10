# Contents

This section describes how contents is integrated on a JupyterLite site and how it is
used.

## The default drive

The files of the default file browser come from two places:

- the _server contents_: the files added at build time and served with the site. They
  are the same for all users, and they are read-only.
- the _browser storage_: the files the user creates or changes. They stay in the browser
  of the user, usually in `IndexedDB`.

The default drive of JupyterLite is a
[`LayeredDrive`](https://jupyterlite.readthedocs.io/en/stable/reference/api/ts/@jupyterlite/services/classes/LayeredDrive.html).
It shows the browser storage on top of the server contents, as one file tree:

```{mermaid}
flowchart TB
    FB[File browser and documents] --> CM[Contents manager]
    K[Kernels] -->|DriveFS| CM
    CM --> L["<b>LayeredDrive</b><br/>default drive"]
    L -->|"reads first<br/>all the changes"| B["<b>BrowserStorageDrive</b><br/>writable layer"]
    L -->|"reads the items the<br/>writable layer does not have"| S["<b>ServerContentsDrive</b><br/>read-only layer"]
    B --> I[("Browser storage<br/>IndexedDB")]
    S --> F[("Site files<br/>files/ and api/contents/")]
```

The layers are two independent drives:

- [`BrowserStorageDrive`](https://github.com/jupyterlab-contrib/jupyterlab-browser-storage)
  comes from the `jupyterlab-browser-storage` package. It only knows about the browser
  storage. The same package is also a JupyterLab extension that adds the drive to
  JupyterLab.
- [`ServerContentsDrive`](https://jupyterlite.readthedocs.io/en/stable/reference/api/ts/@jupyterlite/services/classes/ServerContentsDrive.html)
  reads the files that `jupyter lite build` copies to `files/` and indexes in
  `api/contents/`. It never changes them.

The `LayeredDrive` applies the following rules:

| Operation              | Behavior                                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Open a file            | The copy in the browser storage wins. Without one, the file comes from the server contents.                                  |
| List a directory       | The items of the two layers are merged. For a name in both layers, the item in the browser storage wins.                     |
| Save, create or upload | The change goes to the browser storage. A directory of the server contents is created in the browser storage when needed.    |
| Rename or copy         | The result goes to the browser storage. A renamed item of the server contents stays at its original path.                    |
| Delete                 | Only the item in the browser storage is deleted. An item of the server contents stays, or shows again in its original state. |
| Checkpoints            | They are stored in the browser storage. The server version of a file is always its oldest checkpoint.                        |

As a consequence, a user cannot delete a file of the server contents, and deleting a
changed file restores the original one.

### Customizing the default drive

The plugin `@jupyterlite/services-extension:default-drive` provides the default drive
with the `IDefaultDrive` token of `@jupyterlab/services`. An extension can replace it:
disable this plugin, and provide the token from another plugin.

The `LayeredDrive` works with any two drives that implement `Contents.IDrive`, so a
custom default drive can keep one of the layers and replace the other. For example, to
store the changes with a custom drive and keep the server contents:

```ts
import { IDefaultDrive, ServiceManagerPlugin, Contents } from '@jupyterlab/services';
import { LayeredDrive, ServerContentsDrive } from '@jupyterlite/services';

const defaultDrive: ServiceManagerPlugin<Contents.IDrive> = {
  id: 'my-extension:default-drive',
  autoStart: true,
  provides: IDefaultDrive,
  activate: (): Contents.IDrive => {
    return new LayeredDrive({
      writableDrive: new MyDrive(),
      readOnlyDrive: new ServerContentsDrive(),
    });
  },
};
```

The two layers must reject with a response error that has a `404` status when a path
does not exist, like Jupyter Server does. The `LayeredDrive` uses this error to fall
back to the read-only layer.

## Access within the kernel

By default, contents accessible via the default filebrowser is independent of the
contents accessible within an execution kernel. Making the files available to the kernel
may depend on how kernels are implemented.

### Emscripten kernel

Kernels using Emscripten (like [pyodide](https://github.com/jupyterlite/pyodide-kernel/)
or [xeus kernels](https://github.com/jupyterlite/xeus/)) rely on the
[Emscripten filesystem](https://emscripten.org/docs/api_reference/Filesystem-API.html)
to access their contents. For such cases, `@jupyterlite/services` provides a
[`DriveFS`](https://jupyterlite.readthedocs.io/en/stable/reference/api/ts/@jupyterlite/services/classes/DriveFS.html)
helper class which can be used to mount files in the Emscripten filesystem:

```ts
  const mountpoint = '/drive';
  const { FS, PATH, ERRNO_CODES } = /* provided by the emscripten module */;
  const { baseUrl } = options;
  const { DriveFS } = await import('@jupyterlite/services');

  const driveFS = new DriveFS({
    FS,
    PATH,
    ERRNO_CODES,
    baseUrl, // Website base URL
    driveName: 'my-drive', // Any name of your choosing
    mountpoint,
  });
  FS.mkdir(mountpoint);
  FS.mount(driveFS, {}, mountpoint);
  FS.chdir(mountpoint);
```

After mounting the drive, the Jupyter Server contents (the one displayed in the
filebrowser) will be available within the kernel under the folder `/drive`.

The website base URL is required for the `DriveFS` to request its content from the main
application. Diving into the drive architecture will clarify that.

```{mermaid}
flowchart LR
    subgraph main thread
        direction TB
        M[Main thread]
        M --- C[Contents]
    end
    subgraph webworker
        direction TB
        M -.- K[Kernel]
        K --- FS[Emscripten FS]
        FS --- D[DriveFS]
    end
    S[Service worker] -.-|BroadcastChannel| M
    D -.-|REST API| S
```

Three threads are at play when running a kernel inside JupyterLite:

- The main thread: it executes the main user interface and knows about the filebrowser
  contents.
- The kernel web worker: it executes the kernel (e.g. evaluate the code snippet from a
  notebook sent by the main thread). It mounts a `DriveFS` into the Emscripten
  filesystem.
- The service worker: it serves website assets from cache (to work offline). And it can
  also capture any other network requests.

Assuming the kernel executes the following python snippet code writing into a text file:

```py
Path("dummy.txt").write_text("Writing on Emscripten filesystem")
```

Here is a simplified sequence of the interactions happening to perform the filesystem
operation:

```{mermaid}
sequenceDiagram
  participant P as Python interpreter
  participant F as Emscripten FS
  participant D as DriveFS
  participant S as Service Worker
  participant M as Main thread
  participant C as Contents manager

  P->>+F: Write text into file
  F->>+D: Call put
  D->>+S: Send HTTP POST /api/drive
  S->>+M: Broadcast message via channel
  M->>+C: Call `save`
  C-->>-M: None
  M-->>-S: Response
  S-->>-D: Response
  D-->>-F: Return
  F-->>-P: Done
```

When the code interacts with the filesystem, it interacts with the
[Emscripten virtual filesystem](https://emscripten.org/docs/porting/files/file_systems_overview.html).
This virtual filesystem allows classical code (like the Python snippet in this example)
to run with little or no changes. Moreover, the virtual filesystem enables developers to
provide their own mechanisms for handling filesystem I/O through a
[filesystem API](https://emscripten.org/docs/api_reference/Filesystem-API.html#filesystem-api).
In the sequence diagram, we simplify the API interaction to a single `put` operation (in
reality, multiple calls happen when writing a file). As we've plugged in a custom drive
implementation `DriveFS`, the put resolution becomes the responsibility of that code.
The implemented logic initiates a POST HTTP request to the `/api/drive` endpoint with a
body describing the filesystem operation to be performed. In this case, it looks like:

```json
{
  "method": "put",
  "path": "/dummy.txt",
  "data": { "format": "text", "data": "Writing on Emscripten filesystem" }
}
```

This request is captured by the service worker (defined in the `@jupyterlite/apputils`
package). The service worker forwards the HTTP request to the main thread via a message
in a `BroadcastChannel` named `/sw-api.v1`. This message is received by the
`ServiceWorkerManager` that is instantiated in the plugin
`@jupyterlite/application-extension:service-worker-manager`. The wrapper has access to
the Jupyter contents manager to handle the request. For example, in the case of a `put`
operation, the `save` method of the contents manager will be called. The reply is then
propagated back (through the `BroadcastChannel`, then the network request, and so on) to
the Emscripten filesystem.

Since all open tabs for the same origin may listen to messages on the
`BroadcastChannel`, the request includes a unique identifier (`browsingContextId`) as
part of its payload to identify the browsing context (i.e., browser tab) where the
message originates. When the message comes back to the `ServiceWorkerManager`, it checks
this identifier to ensure the message is for the correct tab.

The need to use an HTTP request arises from the constraint of interfacing a synchronous
API (the Emscripten filesystem) with an asynchronous API (the Jupyter contents manager).

This architecture makes it possible for lite kernels to access contents from a custom
[JupyterLab drive](https://jupyterlab.readthedocs.io/en/latest/api/interfaces/services.Contents.IDrive.html)
to support multiple sources of contents.

## Inspecting the site configuration

JupyterLab and Jupyter Notebook users can opt into the _JupyterLite Site Drive_, a
read-only file browser for inspecting the configuration files of the generated site. In
Jupyter Notebook, it shows as a tab of the file browser page. The setting is disabled by
default. A deployment can enable it by default with the following configuration:

```json
{
  "jupyter-lite-schema-version": 0,
  "jupyter-config-data": {
    "settingsOverrides": {
      "@jupyterlite/application-extension:site-drive": {
        "enabled": true
      }
    }
  }
}
```

Users can also change this value in the Settings Editor. Changes take effect after
reloading the page. The `settingsOverrides` configuration only changes the default and
does not lock the setting. To prevent users from enabling the drive, disable its plugin
at the deployment level:

```json
{
  "jupyter-lite-schema-version": 0,
  "jupyter-config-data": {
    "disabledExtensions": ["@jupyterlite/application-extension:site-drive"]
  }
}
```

The root of the file browser corresponds to the root of the generated site. It contains
the root `jupyter-lite.json`, `jupyter-lite.ipynb`, and `overrides.json` files that are
available, together with the same files under the current application directory, such as
`lab/jupyter-lite.json`. Missing files are omitted.

During a build, `overrides.json` is folded into the corresponding `jupyter-lite.json`.
The `jupyter-lite.json` and `jupyter-lite.ipynb` files are then merged with the page
configuration when the application starts.

This view does not enumerate the original `lite_dir`, the full generated site, bundled
contents, or kernel filesystems. The drive only displays configuration files already
served by the JupyterLite site and makes them easier to discover and download. It does
not expose additional build inputs or provide an access-control boundary. Do not include
secrets in deployed configuration files.
