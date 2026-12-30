import { readFileSync } from 'node:fs'
import { SourceMap, type SourceMapPayload } from 'node:module'
import { basename } from 'node:path'
import {
  DevEnvironment,
  resolveConfig,
  type InlineConfig,
  type Plugin,
  type ViteBuilder,
} from 'vite'
import { assert, expect, type TestContext } from 'vitest'

export const sourcemapModes = [true, 'hidden', 'inline'] as const
type Sourcemap = (typeof sourcemapModes)[number]

export async function createDevEnvironment(
  root: string,
  plugin: Plugin,
  onTestFinished: TestContext['onTestFinished'],
): Promise<DevEnvironment> {
  const config = await resolveConfig(
    {
      root,
      configFile: false,
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true, include: [] },
      build: { sourcemap: false },
      plugins: [plugin],
    },
    'serve',
  )
  const environment = new DevEnvironment('client', config, { hot: false })
  onTestFinished(() => environment.close())
  await environment.init()
  return environment
}

export function sourcemapBuildConfig(
  root: string,
  entry: string,
  plugin: Plugin,
  sourcemap: Sourcemap,
): InlineConfig {
  return {
    root,
    configFile: false,
    logLevel: 'silent',
    builder: { sharedConfigBuild: true },
    build: {
      write: false,
      minify: false,
      sourcemap: false,
    },
    environments: { ssr: { build: { ssr: entry, sourcemap } } },
    plugins: [plugin],
  }
}

export function getBuildSourcemap(
  result: Awaited<ReturnType<ViteBuilder['build']>>,
): { code: string; map: SourceMapPayload } {
  assert('output' in result, 'Expected a single build output')
  const entry = result.output.find(
    (item) => item.type === 'chunk' && item.isEntry,
  )
  assert(entry?.type === 'chunk', 'Missing entry chunk')
  assert(entry.map, 'Missing entry sourcemap')
  return { code: entry.code, map: JSON.parse(entry.map.toString()) }
}

export function expectOriginalThrow(
  code: string,
  map: SourceMapPayload,
  file: string,
  message: string,
): void {
  const lines = code.split('\n')
  const line = lines.findIndex((line) => line.includes(message))
  const originalLine = readFileSync(file, 'utf8')
    .split('\n')
    .findIndex((line) => line.includes(message))
  expect(line).toBeGreaterThanOrEqual(0)
  expect(originalLine).toBeGreaterThanOrEqual(0)
  const column = lines[line].indexOf('throw')
  expect(column).toBeGreaterThanOrEqual(0)
  const origin = new SourceMap(map).findOrigin(line + 1, column + 1)
  assert('fileName' in origin, `Missing original position for ${message}`)
  expect(basename(origin.fileName.split('?')[0])).toBe(basename(file))
  expect(origin.lineNumber).toBe(originalLine + 1)
}
