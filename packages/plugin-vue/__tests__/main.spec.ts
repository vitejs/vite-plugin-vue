import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build, normalizePath } from 'vite'
import { expect, it, vi } from 'vitest'
import vue from '../src/index'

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
