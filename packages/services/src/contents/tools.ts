// Copyright (c) Jupyter Development Team.
// Distributed under the terms of the Modified BSD License.

import { ServerConnection } from '@jupyterlab/services';

export function notFoundError(path: string): ServerConnection.ResponseError {
  const response = new Response(null, { status: 404, statusText: 'Not Found' });
  return new ServerConnection.ResponseError(response, `Path ${path} does not exist.`);
}

/**
 * The error Jupyter Server returns when a binary file is requested as text.
 */
export function notUtf8Error(path: string): ServerConnection.ResponseError {
  const response = new Response(null, { status: 400, statusText: 'bad format' });
  return new ServerConnection.ResponseError(response, `${path} is not UTF-8 encoded`);
}

/**
 * The error Jupyter Server returns for a write to a read-only location.
 */
export function readOnlyError(path: string): ServerConnection.ResponseError {
  const response = new Response(null, { status: 403, statusText: 'Forbidden' });
  return new ServerConnection.ResponseError(response, `${path} is read-only.`);
}

/**
 * The error Jupyter Server returns when the target of a rename exists.
 */
export function conflictError(path: string): ServerConnection.ResponseError {
  const response = new Response(null, { status: 409, statusText: 'Conflict' });
  return new ServerConnection.ResponseError(response, `File already exists: ${path}`);
}
