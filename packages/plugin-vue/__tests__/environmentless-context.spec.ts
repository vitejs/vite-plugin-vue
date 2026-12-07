import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import vue from '../src/index'

const source = `<template><div>{{ a }}</div></template>
<script setup>const a = 1</script>
`

function createPluginContext() {
  return {
    warn: vi.fn(),
    error: vi.fn((error: unknown) => {
      throw error
    }),
    addWatchFile: vi.fn(),
  } as any
}

describe('plugin hooks', () => {
  it('handle contexts without a Vite environment', async ({
    onTestFinished,
  }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-vue-'))
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))

    const filename = path.join(dir, 'Comp.vue')
    fs.writeFileSync(filename, source)

    const plugin = vue()
    ;(plugin.configResolved as any)({
      root: dir,
      command: 'build',
      isProduction: true,
      dev: {},
      build: {},
      css: {},
      define: {},
      logger: { warn: vi.fn() },
    })

    const context = createPluginContext()
    const load = (plugin.load as any).handler
    const transform = (plugin.transform as any).handler

    expect(
      load.call(context, `${filename}?vue&type=script&src=Comp.ts`, {}),
    ).toContain('const a = 1')
    expect(
      load.call(context, `${filename}?vue&type=script`, {}).code,
    ).toContain('const a = 1')

    const result = await transform.call(
      context,
      '<template><div>{{ a }}</div></template>',
      `${filename}?vue&type=template`,
      {},
    )
    expect(result.code).toContain('function render')
  })
})
