import { readFileSync } from 'node:fs'
import type { SourceMapPayload } from 'node:module'
import { resolve } from 'node:path'
import { createBuilder } from 'vite'
import { assert, expect, test } from 'vitest'
import {
  createDevEnvironment,
  expectOriginalThrow,
  getBuildSourcemap,
  sourcemapBuildConfig,
  sourcemapModes,
} from '../../test-utils/sourcemap'
import vue from '../src'
import { resolveEnvironmentOptions } from '../src/utils/environmentOptions'

const root = resolve(import.meta.dirname, 'fixtures/environment-sourcemap')
const sources = [
  ['ScriptTs.vue', 'error from TypeScript'],
  ['ScriptSetupJs.vue', 'error from script setup'],
] as const

test('lets an environment disable top-level sourcemaps', () => {
  const options = { ...vue().api!.options, sourceMap: true }
  const resolved = resolveEnvironmentOptions(options, {
    command: 'build',
    build: { sourcemap: false },
  })
  expect(resolved.sourceMap).toBe(false)
})

test('generates dev sourcemaps with build.sourcemap disabled', async ({
  onTestFinished,
}) => {
  const environment = await createDevEnvironment(root, vue(), onTestFinished)
  await environment.transformRequest('/ScriptTs.vue')

  for (const [file, message] of sources) {
    const url =
      file === 'ScriptTs.vue'
        ? `/${file}?vue&type=script&setup=true&lang.ts`
        : `/${file}`
    const result = await environment.transformRequest(url)
    assert(result?.map, `Missing dev sourcemap for ${file}`)
    expectOriginalThrow(
      result.code,
      result.map as SourceMapPayload,
      resolve(root, file),
      message,
    )
  }
})

test.each(sourcemapModes)(
  'uses build.sourcemap: %s from the SSR environment',
  async (sourcemap) => {
    const builder = await createBuilder(
      sourcemapBuildConfig(root, 'entry.js', vue(), sourcemap),
    )
    const output = await builder.build(builder.environments.ssr)
    const result = getBuildSourcemap(output)

    for (const [file, message] of sources) {
      expectOriginalThrow(result.code, result.map, resolve(root, file), message)
    }
    expect(result.map.sourcesContent).toContain(
      readFileSync(resolve(root, 'template.html'), 'utf8'),
    )
  },
)
