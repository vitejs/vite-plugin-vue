import path from 'node:path'
import {
  type ResolvedConfig,
  type ResolvedEnvironmentOptions,
  isFileLoadingAllowed,
  normalizePath,
} from 'vite'
import type { ResolvedOptions } from '../index'

/**
 * Throw if `filename` is outside the dev server's `server.fs.allow` list.
 * Call this immediately before reading the file from disk.
 */
export function assertFileLoadingAllowed(
  options: ResolvedOptions,
  environmentConfig: (ResolvedConfig & ResolvedEnvironmentOptions) | undefined,
  filename: string,
): void {
  const { devServer } = options
  if (!devServer) {
    return
  }
  if (!path.isAbsolute(filename)) {
    throw new Error(
      `assertFileLoadingAllowed() called with relative filename: ${filename}`,
    )
  }

  if (
    isFileLoadingAllowed(
      environmentConfig ??
        (devServer.config as ResolvedConfig & ResolvedEnvironmentOptions),
      normalizePath(filename),
    )
  ) {
    return
  }
  // Tag the error with `ERR_DENIED_ID` so Vite responds with a 403. Vite
  // versions that don't recognize this code fall back to a generic 500.
  const err: Error & { code?: string; id?: string } = new Error(
    `Denied ID ${filename}`,
  )
  err.code = 'ERR_DENIED_ID'
  err.id = filename
  throw err
}
