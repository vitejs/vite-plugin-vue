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
// we use a separate descriptor cache for HMR purposes.
// The main cached descriptors are parsed from SFCs that may have been
// transformed by other plugins, e.g. vue-macros;
// The HMR cached descriptors are based on the raw, pre-transform SFCs.
export const hmrCache = new Map<string, SFCDescriptor>()
const prevCache = new Map<string, SFCDescriptor | undefined>()

interface DescriptorCacheMeta {
  options: WeakRef<ResolvedOptions>
  compiler: WeakRef<ResolvedOptions['compiler']>
  root: string
  isProduction: boolean | undefined
  sourceMap: boolean
  isDev: boolean
  devToolsEnabled: boolean | undefined
  templateCompilerOptionsKey: string
  scriptKey: string
  featuresKey: string
  hasErrors: boolean
}

const descriptorMetaCache = new WeakMap<SFCDescriptor, DescriptorCacheMeta>()
const fnIds = new WeakMap<Function, number>()
let nextFnId = 0

function serializeOption(
  value: unknown,
  seen = new Set<object>(),
): string | null {
  if (typeof value === 'undefined') return 'u'
  if (value == null) return 'null'
  switch (typeof value) {
    case 'boolean':
    case 'number':
      return String(value)
    case 'string':
      return JSON.stringify(value)
    case 'function': {
      let id = fnIds.get(value)
      if (id === undefined) {
        id = ++nextFnId
        fnIds.set(value, id)
      }
      return `f:${id}`
    }
    case 'symbol':
      return `s:${String(value)}`
    case 'bigint':
      return `b:${value}`
  }
  if (value instanceof RegExp) return `r:${value.toString()}`
  if (seen.has(value)) return 'c'
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== Object.prototype && proto != null) {
    return null
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const items: string[] = []
      for (const item of value) {
        const serialized = serializeOption(item, seen)
        if (serialized == null) return null
        items.push(serialized)
      }
      return `[${items.join(',')}]`
    }
    const keys = Object.keys(value).sort()
    const record = value as Record<string, unknown>
    const entries: string[] = []
    for (const key of keys) {
      const serialized = serializeOption(record[key], seen)
      if (serialized == null) return null
      entries.push(`${JSON.stringify(key)}:${serialized}`)
    }
    return `{${entries.join(',')}}`
  } finally {
    seen.delete(value)
  }
}

export function createDescriptor(
  filename: string,
  source: string,
  options: ResolvedOptions,
  hmr = false,
): SFCParseResult {
  const {
    root,
    isProduction,
    sourceMap,
    compiler,
    template,
    script,
    features,
    devServer,
    devToolsEnabled,
  } = options
  const isDev = Boolean(devServer)
  const templateCompilerOptionsKey =
    !hmr && template?.compilerOptions
      ? serializeOption(template.compilerOptions)
      : ''
  const scriptKey = !hmr && script ? serializeOption(script) : ''
  const featuresKey = !hmr && features ? serializeOption(features) : ''
  const canUseCache =
    !hmr &&
    templateCompilerOptionsKey != null &&
    scriptKey != null &&
    featuresKey != null

  const _cache = hmr ? hmrCache : cache
  if (canUseCache) {
    const existing = _cache.get(filename)
    if (existing && existing.source === source) {
      const meta = descriptorMetaCache.get(existing)
      if (
        meta &&
        !meta.hasErrors &&
        meta.options.deref() === options &&
        meta.compiler.deref() === compiler &&
        meta.root === root &&
        meta.isProduction === isProduction &&
        meta.sourceMap === sourceMap &&
        meta.isDev === isDev &&
        meta.devToolsEnabled === devToolsEnabled &&
        meta.templateCompilerOptionsKey === templateCompilerOptionsKey &&
        meta.scriptKey === scriptKey &&
        meta.featuresKey === featuresKey
      ) {
        return { descriptor: existing, errors: [] }
      }
    }
  }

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

  if (canUseCache) {
    descriptorMetaCache.set(descriptor, {
      options: new WeakRef(options),
      compiler: new WeakRef(compiler),
      root,
      isProduction,
      sourceMap,
      isDev,
      devToolsEnabled,
      templateCompilerOptionsKey,
      scriptKey,
      featuresKey,
      hasErrors: errors.length > 0,
    })
  } else if (!hmr) {
    descriptorMetaCache.delete(descriptor)
  }
  _cache.set(filename, descriptor)
  return { descriptor, errors }
}

export function getPrevDescriptor(filename: string): SFCDescriptor | undefined {
  return prevCache.get(filename)
}

export function invalidateDescriptor(filename: string, hmr = false): void {
  const _cache = hmr ? hmrCache : cache
  const prev = _cache.get(filename)
  _cache.delete(filename)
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
  const _cache = hmr ? hmrCache : cache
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
  // this is only used for pre-compiled <style src> with scoped flag
  return {
    filename,
    id: query.id || '',
    styles: [
      {
        scoped: query.scoped,
        loc: {
          start: { line: 0, column: 0 },
        },
      } as any,
    ],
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
