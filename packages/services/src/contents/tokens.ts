// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { MIME as BROWSER_STORAGE_MIME } from 'jupyterlab-browser-storage';

export { FILE } from 'jupyterlab-browser-storage';

/**
 * Commonly-used mimetypes
 *
 * TODO: export `MIME` from `jupyterlab-browser-storage` when it has `CSS`.
 */
export const MIME = { ...BROWSER_STORAGE_MIME, CSS: 'text/css' };
