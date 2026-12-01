import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build, normalizePath } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import * as compiler from 'vue/compiler-sfc'
import type { ResolvedOptions } from '../src/index'
import vue from '../src/index'
import { transformMain } from '../src/main'

describe('transformMain', () => {
  it('forwards inline template warnings to the plugin context', async ({
    onTestFinished,
  }) => {
    const source =
      '<script setup>const msg = "hi"</script><template>{{ msg }}</template>'
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-vue-'))
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
    const filename = path.join(root, 'Comp.vue')
    fs.writeFileSync(filename, source)
    const warnOnInterpolation: NonNullable<
      compiler.CompilerOptions['nodeTransforms']
    >[number] = (node, context) => {
      if (node.type === 5) {
        context.onWarn(
          Object.assign(new SyntaxError('custom warning'), {
            code: 0,
            loc: node.loc,
          }),
        )
      }
    }
    const options = {
      root,
      isProduction: true,
      sourceMap: false,
      compiler,
      template: { compilerOptions: { nodeTransforms: [warnOnInterpolation] } },
    } as ResolvedOptions
    const pluginContext = { warn: vi.fn() } as any

    await transformMain(source, filename, options, pluginContext, false, false)

    expect(pluginContext.warn).toHaveBeenCalledExactlyOnceWith({
      id: filename,
      message: expect.stringMatching(/^custom warning\n.*\{\{ msg \}\}/s),
    })
  })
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
