import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedOptions } from '../src/index'
import { resolveCompiler } from '../src/compiler'
import { transformMain } from '../src/main'
import {
  getDescriptor,
  invalidateDescriptor,
} from '../src/utils/descriptorCache'

const compiler = resolveCompiler(process.cwd())

const source = `<template><div class="box">hi</div></template>
<script setup>const a = 1</script>
`

let dir: string
let filename: string

// Seeding the HMR cache requires an existing file.
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-vue-hmr-'))
  filename = path.join(dir, 'Comp.vue')
  fs.writeFileSync(filename, source)
  return () => {
    invalidateDescriptor(filename)
    invalidateDescriptor(filename, true)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createOptions(devServer?: unknown): ResolvedOptions {
  return {
    root: dir,
    isProduction: true,
    sourceMap: false,
    cssDevSourcemap: false,
    devServer,
    compiler,
  } as ResolvedOptions
}

function createPluginContext() {
  return {
    warn: vi.fn(),
    error: vi.fn((error: unknown) => {
      throw error
    }),
    environment: { config: { server: { fs: { strict: false } } } },
  } as any
}

describe('HMR descriptor cache', () => {
  it('parses the transformed SFC once during a build', async () => {
    const transformedSource = source.replace(
      'class="box"',
      'class="box" data-testid="box"',
    )
    const parse = vi.fn(compiler.parse)
    const options = { ...createOptions(), compiler: { ...compiler, parse } }

    await transformMain(
      transformedSource,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )

    const parsedSources = parse.mock.calls.map(([code]) => code)
    expect(parsedSources).toStrictEqual([transformedSource])
  })

  it('populates the cache when a dev server is present', async () => {
    const devServer = {
      config: { server: { fs: { strict: false } } },
      watcher: { on: vi.fn() },
    }
    const options = createOptions(devServer)

    await transformMain(
      source,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )

    expect(
      getDescriptor(filename, options, undefined, false, true),
    ).toBeDefined()
  })

  it('invalidates descriptors for both sourcemap settings', () => {
    const variants = [false, true].map((sourceMap) => ({
      ...createOptions(),
      sourceMap,
    }))

    for (const options of variants) {
      expect(getDescriptor(filename, options, undefined)?.source).toBe(source)
    }

    const updated = source.replace('hi', 'updated')
    fs.writeFileSync(filename, updated)
    invalidateDescriptor(filename)

    for (const options of variants) {
      expect(getDescriptor(filename, options, undefined)?.source).toBe(updated)
    }
  })
})
