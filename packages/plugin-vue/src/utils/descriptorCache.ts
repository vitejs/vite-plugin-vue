import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { CompilerError, SFCDescriptor } from 'vue/compiler-sfc'
import { normalizePath } from 'vite'
import type { ResolvedConfig, ResolvedEnvironmentOptions } from 'vite'
import type { ResolvedOptions, VueQuery } from '../index'
import { assertFileLoadingAllowed } from './fsServe'

// compiler-sfc should be exported so it can be re-used
export interface SFCParseResult {
  descriptor: SFCDescriptor
  errors: (CompilerError | SyntaxError)[]
}

export const cache = new Map<string, SFCDescriptor>()
const noSourceMapCache = new Map<string, SFCDescriptor>()
// we use a separate descriptor cache for HMR purposes.
// The main cached descriptors are parsed from SFCs that may have been
// transformed by other plugins, e.g. vue-macros;
// The HMR cached descriptors are based on the raw, pre-transform SFCs.
export const hmrCache = new Map<string, SFCDescriptor>()
const prevCache = new Map<string, SFCDescriptor | undefined>()

function getCache(hmr: boolean, sourceMap: boolean) {
  return hmr ? hmrCache : sourceMap ? cache : noSourceMapCache
}

export function createDescriptor(
  filename: string,
  source: string,
  {
    root,
    isProduction,
    sourceMap,
    compiler,
    template,
    features,
  }: ResolvedOptions,
  hmr = false,
): SFCParseResult {
  const { descriptor, errors } = compiler.parse(source, {
    filename,
    sourceMap,
    templateParseOptions: template?.compilerOptions,
  })

  // ensure the path is normalized in a way that is consistent inside
  // project (relative to root) and on different systems.
  const normalizedPath = normalizePath(path.relative(root, filename))

  const componentIdGenerator = features?.componentIdGenerator
  if (componentIdGenerator === 'filepath') {
    descriptor.id = getHash(normalizedPath)
  } else if (componentIdGenerator === 'filepath-source') {
    descriptor.id = getHash(normalizedPath + source)
  } else if (typeof componentIdGenerator === 'function') {
    descriptor.id = componentIdGenerator(
      normalizedPath,
      source,
      isProduction,
      getHash,
    )
  } else {
    descriptor.id = getHash(normalizedPath + (isProduction ? source : ''))
  }

  getCache(hmr, sourceMap).set(filename, descriptor)
  return { descriptor, errors }
}

export function getPrevDescriptor(filename: string): SFCDescriptor | undefined {
  return prevCache.get(filename)
}

export function invalidateDescriptor(filename: string, hmr = false): void {
  if (hmr) {
    const prev = hmrCache.get(filename)
    hmrCache.delete(filename)
    if (prev) {
      prevCache.set(filename, prev)
    }
    return
  }
  const prev = cache.get(filename) ?? noSourceMapCache.get(filename)
  cache.delete(filename)
  noSourceMapCache.delete(filename)
  if (prev) {
    prevCache.set(filename, prev)
  }
}

export interface ExtendedSFCDescriptor extends SFCDescriptor {
  isTemp?: boolean
}

export function getDescriptor(
  filename: string,
  options: ResolvedOptions,
  environmentConfig: (ResolvedConfig & ResolvedEnvironmentOptions) | undefined,
  createIfNotFound = true,
  hmr = false,
  code?: string,
): SFCDescriptor | undefined {
  const _cache = getCache(hmr, options.sourceMap)
  if (_cache.has(filename)) {
    return _cache.get(filename)!
  }
  if (createIfNotFound) {
    let source = code
    if (source === undefined) {
      assertFileLoadingAllowed(options, environmentConfig, filename)
      source = fs.readFileSync(filename, 'utf-8')
    }
    const { descriptor, errors } = createDescriptor(
      filename,
      source,
      options,
      hmr,
    )
    if (errors.length && !hmr) {
      throw errors[0]
    }
    return descriptor
  }
}

export function getSrcDescriptor(
  filename: string,
  query: VueQuery,
): SFCDescriptor {
  if (query.scoped) {
    return cache.get(`${filename}?src=${query.src}`)!
  }
  return cache.get(filename)!
}

export function getTempSrcDescriptor(
  filename: string,
  query: VueQuery,
): ExtendedSFCDescriptor {
  // External styles can be transformed without the main SFC when it is cached.
  // Pre-compiled imports use `id`, while generated scoped src imports use `src`.
  const styles: SFCDescriptor['styles'] = []
  styles[query.index || 0] = {
    scoped: query.scoped,
    loc: {
      start: { line: 0, column: 0 },
    },
  } as any
  return {
    filename,
    id: query.id || (query.scoped ? query.src : '') || '',
    styles,
    isTemp: true,
  } as ExtendedSFCDescriptor
}

export function setSrcDescriptor(
  filename: string,
  entry: SFCDescriptor,
  scoped?: boolean,
): void {
  if (scoped) {
    // if multiple Vue files use the same src file, they will be overwritten
    // should use other key
    cache.set(`${filename}?src=${entry.id}`, entry)
    return
  }
  cache.set(filename, entry)
}

function getHash(text: string): string {
  return crypto.hash('sha256', text, 'hex').substring(0, 8)
}
