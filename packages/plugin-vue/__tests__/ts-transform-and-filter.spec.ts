import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import * as vite from 'vite'
import vue from '../src'

vi.mock('vite', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vite')>()
  return {
    ...actual,
    transformWithOxc: vi.fn(actual.transformWithOxc),
  }
})

const fixtureRoot = path.resolve(
  import.meta.dirname,
  'fixtures/ts-transform-and-filter',
)

beforeEach(() => {
  vi.mocked(vite.transformWithOxc).mockClear()
})

test('skips transformWithOxc and script/raw/url transform calls during build', async ({
  onTestFinished,
}) => {
  vi.stubEnv('NODE_ENV', 'production')
  onTestFinished(() => vi.unstubAllEnvs())

  const plugin = vue()
  const transformSpy = vi.spyOn(
    plugin.transform as { handler: (...args: any[]) => any },
    'handler',
  )
  const parsedIds: string[] = []

  await vite.build({
    configFile: false,
    root: fixtureRoot,
    logLevel: 'silent',
    plugins: [
      plugin,
      {
        name: 'assert-valid-js',
        transform(code, id) {
          if (id.endsWith('.vue')) {
            parsedIds.push(path.basename(id))
            this.parse(code)
          }
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.join(fixtureRoot, 'entry.js'),
        formats: ['es'],
      },
      rollupOptions: {
        external: ['vue'],
      },
    },
  })

  expect(vite.transformWithOxc).not.toHaveBeenCalled()
  expect(parsedIds.sort()).toStrictEqual([
    'ExtTemplate.vue',
    'NoTemplate.vue',
    'SetupInline.vue',
    'SetupTsx.vue',
  ])

  const transformedIds = transformSpy.mock.calls.map(([, id]) => id as string)
  expect(
    transformedIds.some(
      (id) =>
        id.includes('type=script') ||
        id.includes('?raw') ||
        id.includes('?url'),
    ),
  ).toBe(false)
})

test('skips script sub-block transforms while rebuilding on external <script src> changes', async ({
  onTestFinished,
}) => {
  vi.stubEnv('NODE_ENV', 'production')
  onTestFinished(() => vi.unstubAllEnvs())

  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'plugin-vue-watch-'),
  )
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))

  fs.mkdirSync(path.join(root, 'a&raw=1'))
  fs.writeFileSync(
    path.join(root, 'a&raw=1/Comp.vue'),
    `<script setup lang="ts">\nconst n: number = 1\n</script>\n<template><span>{{ n }}</span></template>`,
  )
  fs.writeFileSync(
    path.join(root, 'ext.ts'),
    'export default { data: () => ({ label: "initial-value" as string }) }\n',
  )
  fs.writeFileSync(
    path.join(root, 'SrcScript.vue'),
    `<script lang="ts" src="./ext.ts"></script>\n<template><span>{{ (label as string) }}</span></template>`,
  )
  fs.writeFileSync(
    path.join(root, 'entry.js'),
    `export { default as Comp } from './a&raw=1/Comp.vue'\nexport { default as SrcScript } from './SrcScript.vue'\n`,
  )

  const plugin = vue()
  const transformSpy = vi.spyOn(
    plugin.transform as { handler: (...args: any[]) => any },
    'handler',
  )
  const generations: string[] = []
  const watcher = (await vite.build({
    configFile: false,
    root,
    logLevel: 'silent',
    plugins: [
      plugin,
      {
        name: 'capture-watch-output',
        generateBundle(_options, bundle) {
          generations.push(
            Object.values(bundle)
              .filter((item) => item.type === 'chunk')
              .map((item) => item.code)
              .join('\n'),
          )
        },
      },
    ],
    build: {
      write: false,
      watch: {},
      lib: {
        entry: path.join(root, 'entry.js'),
        formats: ['es'],
      },
      rollupOptions: {
        external: ['vue'],
      },
    },
  })) as vite.Rollup.RollupWatcher
  onTestFinished(() => watcher.close())

  await expect.poll(() => generations.length).toBeGreaterThan(0)
  expect(generations[0]).toContain('initial-value')

  const transformedIds = transformSpy.mock.calls.map(([, id]) => id as string)
  expect(transformedIds.some((id) => id.includes('a&raw=1/Comp.vue'))).toBe(
    true,
  )
  expect(transformedIds.some((id) => id.includes('type=script'))).toBe(false)
  expect(vite.transformWithOxc).toHaveBeenCalledTimes(1)

  const initialCount = generations.length
  fs.writeFileSync(
    path.join(root, 'ext.ts'),
    'export default { data: () => ({ label: "updated-value" as string }) }\n',
  )
  await expect
    .poll(() => generations.slice(initialCount).join('\n'))
    .toContain('updated-value')
})
