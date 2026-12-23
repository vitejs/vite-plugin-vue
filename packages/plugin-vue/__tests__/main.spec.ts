import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build, normalizePath, resolveConfig } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import * as compiler from 'vue/compiler-sfc'
import type { ResolvedOptions } from '../src/index'
import vue from '../src/index'
import { transformMain } from '../src/main'
import { getResolvedScript, resolveScriptBlock } from '../src/script'
import { createDescriptor } from '../src/utils/descriptorCache'

describe('transformMain', () => {
  for (const scenario of [
    'with a cold cache',
    'with a warm cache',
    'before a compile error',
  ]) {
    it(`forwards inline template warnings ${scenario}`, async ({
      onTestFinished,
    }) => {
      const source =
        '<script setup>const msg = "hi"</script>\n<template>  {{ msg }}</template>'
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-vue-'))
      onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
      const filename = path.join(root, 'Comp.vue')
      fs.writeFileSync(filename, source)
      const warnOnInterpolation: NonNullable<
        compiler.CompilerOptions['nodeTransforms']
      >[number] = (node, context) => {
        if ((node.type as number) === 5) {
          context.onWarn(
            Object.assign(new SyntaxError('custom warning'), {
              code: 0,
              loc: node.loc,
            }),
          )
          if (scenario === 'before a compile error') {
            context.onError(
              Object.assign(new SyntaxError('custom error'), {
                code: 0,
                loc: node.loc,
              }),
            )
          }
        }
      }
      const compileScript = vi.fn(compiler.compileScript)
      const options = {
        root,
        isProduction: true,
        sourceMap: true,
        compiler: {
          ...compiler,
          compileScript,
          // Vue versions before 3.4.3 compile without the original SFC AST.
          version:
            scenario === 'before a compile error' ? '3.4.2' : compiler.version,
        },
        template: {
          compilerOptions: { nodeTransforms: [warnOnInterpolation] },
        },
      } as ResolvedOptions
      const pluginContext = { warn: vi.fn(), error: vi.fn() } as any

      if (scenario === 'with a warm cache') {
        const { descriptor } = createDescriptor(filename, source, options)
        resolveScriptBlock(descriptor, options, false, false)
        expect(getResolvedScript(descriptor, false)?.warnings).toMatchObject([
          { message: 'custom warning', loc: { source: '{{ msg }}' }, source },
        ])
      }

      const transform = transformMain(
        source,
        filename,
        options,
        pluginContext,
        false,
        false,
      )
      if (scenario === 'before a compile error') {
        await expect(transform).rejects.toThrow('custom error')
        expect(pluginContext.error).toHaveBeenCalledAfter(pluginContext.warn)
      } else {
        await transform
      }

      expect(compileScript).toHaveBeenCalledTimes(1)
      expect(pluginContext.warn).toHaveBeenCalledExactlyOnceWith({
        id: filename,
        loc: { file: filename, line: 2, column: 12 },
        message: expect.stringMatching(
          /^custom warning\n[\s\S]*\b2\s*\|\s*<template> {2}\{\{ msg \}\}/,
        ),
      })
    })
  }
})

it('reports inline template errors with a rollup location', async ({
  onTestFinished,
}) => {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'plugin-vue-'),
  )
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))

  const file = normalizePath(path.join(root, 'Comp.vue'))
  fs.writeFileSync(
    file,
    [
      '<script setup>const msg = "hi"</script>',
      '<template>',
      '  <span v-if="msg" v-else>{{ msg }}</span>',
      '</template>',
    ].join('\n'),
  )

  vi.stubEnv('NODE_ENV', 'production')
  onTestFinished(() => vi.unstubAllEnvs())

  await expect(
    build({
      root,
      input: file,
      logLevel: 'silent',
      plugins: [vue()],
      build: { write: false },
    }),
  ).rejects.toMatchObject({
    errors: expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining(
          'v-else/v-else-if has no adjacent v-if',
        ),
        loc: { file, line: 3, column: 3 },
      }),
    ]),
  })
})

it('uses the top-level sourcemap option when a hook has no environment', async ({
  onTestFinished,
}) => {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'plugin-vue-'),
  )
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))

  const file = normalizePath(path.join(root, 'Comp.vue'))
  const source =
    '<script setup lang="ts">const message: string = "hello"</script>\n' +
    '<template>{{ message }}</template>'
  fs.writeFileSync(file, source)

  const plugin = vue()
  await resolveConfig(
    {
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      build: { sourcemap: true },
    },
    'build',
  )

  const context = {
    warn: vi.fn(),
    error: vi.fn((error: unknown) => {
      throw error
    }),
  }
  const transform = (
    plugin.transform as { handler: (this: object, ...args: any[]) => any }
  ).handler
  const load = (
    plugin.load as { handler: (this: object, ...args: any[]) => any }
  ).handler
  await transform.call(context, source, file)
  const loaded = load.call(
    context,
    `${file}?vue&type=script&setup=true&lang.ts`,
  )
  expect(loaded?.map?.sources).toContain(file)
})
