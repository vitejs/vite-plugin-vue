import type { SourceMapPayload } from 'node:module'
import { resolve } from 'node:path'
import { createBuilder, resolveConfig } from 'vite'
import { assert, expect, test } from 'vitest'
import {
  createDevEnvironment,
  expectOriginalThrow,
  getBuildSourcemap,
  sourcemapBuildConfig,
  sourcemapModes,
} from '../../test-utils/sourcemap'
import vueJsx from '../src'
import { resolveSourceMap } from '../src/sourcemap'

const root = resolve(import.meta.dirname, 'fixtures')
const file = resolve(root, 'Comp.tsx')
const message = 'error from TSX'

test('lets an environment disable top-level sourcemaps', () => {
  expect(
    resolveSourceMap(true, { command: 'build', build: { sourcemap: false } }),
  ).toBe(false)
})

test('generates dev sourcemaps with build.sourcemap disabled', async ({
  onTestFinished,
}) => {
  const environment = await createDevEnvironment(root, vueJsx(), onTestFinished)
  const result = await environment.transformRequest('/Comp.tsx')
  assert(result?.map, 'Missing dev sourcemap for Comp.tsx')
  expectOriginalThrow(
    result.code,
    result.map as SourceMapPayload,
    file,
    message,
  )
})

test.each(sourcemapModes)(
  'uses build.sourcemap: %s from the SSR environment',
  async (sourcemap) => {
    const builder = await createBuilder(
      sourcemapBuildConfig(root, 'Comp.tsx', vueJsx(), sourcemap),
    )
    const output = await builder.build(builder.environments.ssr)
    const result = getBuildSourcemap(output)
    expectOriginalThrow(result.code, result.map, file, message)
  },
)

test('uses the top-level sourcemap option when the transform has no environment', async () => {
  const plugin = vueJsx()
  await resolveConfig(
    {
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      build: { sourcemap: true },
    },
    'build',
  )

  const transform = (
    plugin.transform as { handler: (this: object, ...args: any[]) => any }
  ).handler
  const file = '/Comp.tsx'
  const result = await transform.call({}, 'export default () => <div />', file)
  expect(result?.map?.sources).toContain(file)
})
