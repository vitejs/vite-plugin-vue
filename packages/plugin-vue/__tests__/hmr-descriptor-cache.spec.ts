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

  it('reuses cached descriptor across client and ssr transforms for unchanged source', async () => {
    const parse = vi.fn(compiler.parse)
    const options = { ...createOptions(), compiler: { ...compiler, parse } }

    await transformMain(
      source,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )
    await transformMain(
      source,
      filename,
      options,
      createPluginContext(),
      true,
      false,
    )

    expect(parse).toHaveBeenCalledTimes(1)
  })

  it('does not share cached descriptor across different plugin options instances', async () => {
    const parse = vi.fn(compiler.parse)
    const optionsA = { ...createOptions(), compiler: { ...compiler, parse } }
    const optionsB = { ...createOptions(), compiler: { ...compiler, parse } }

    await transformMain(
      source,
      filename,
      optionsA,
      createPluginContext(),
      false,
      false,
    )
    await transformMain(
      source,
      filename,
      optionsB,
      createPluginContext(),
      false,
      false,
    )

    expect(parse).toHaveBeenCalledTimes(2)
  })

  it('re-parses when source or template compilerOptions change in place', async () => {
    const parse = vi.fn(compiler.parse)
    const compilerOptions = { delimiters: ['{{', '}}'] as [string, string] }
    const options = {
      ...createOptions(),
      compiler: { ...compiler, parse },
      template: { compilerOptions },
    }
    const tplSource =
      '<template><div>[[ a ]]</div></template><script setup>const a = 1</script>'

    const first = await transformMain(
      tplSource,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )
    expect(first?.code).toContain('[[ a ]]')

    compilerOptions.delimiters = ['[[', ']]']
    const second = await transformMain(
      tplSource,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )
    expect(second?.code).not.toContain('[[ a ]]')

    await transformMain(
      tplSource.replace('const a = 1', 'const a = 2'),
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )

    expect(parse).toHaveBeenCalledTimes(3)
  })

  it('re-parses when nested expressionPlugins or features options mutate in place', async () => {
    const parse = vi.fn(compiler.parse)
    const expressionPlugins: any[] = [
      ['pipelineOperator', { proposal: 'minimal' }],
    ]
    const features = { propsDestructure: true }
    const options = {
      ...createOptions(),
      compiler: { ...compiler, parse },
      template: { compilerOptions: { expressionPlugins } },
      features,
    }
    const pipeSource =
      '<template><div>{{ a |> fn }}</div></template><script setup>const a = 1; const fn = (x) => x</script>'

    await transformMain(
      pipeSource,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )
    expect(parse).toHaveBeenCalledTimes(1)

    expressionPlugins.pop()
    await expect(
      transformMain(
        pipeSource,
        filename,
        options,
        createPluginContext(),
        false,
        false,
      ),
    ).rejects.toThrow(/Error parsing JavaScript expression|Unexpected token/)
    expect(parse).toHaveBeenCalledTimes(2)

    features.propsDestructure = false
    await transformMain(
      source,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )
    features.propsDestructure = true
    await transformMain(
      source,
      filename,
      options,
      createPluginContext(),
      false,
      false,
    )
    expect(parse).toHaveBeenCalledTimes(4)
  })

  it('clears stale metadata when an uncacheable options parse reuses a descriptor', async () => {
    class CustomFs {
      fileExists = () => false
      readFile = () => undefined
    }
    const scopedSource =
      '<template><div class="box">hi</div></template><style scoped>.box { color: red; }</style>'
    const optionsA = {
      ...createOptions(),
      features: { componentIdGenerator: 'filepath' as const },
    }
    const optionsB = {
      ...createOptions(),
      script: { fs: new CustomFs() },
      features: { componentIdGenerator: 'filepath-source' as const },
    }

    const firstA = await transformMain(
      scopedSource,
      filename,
      optionsA,
      createPluginContext(),
      false,
      false,
    )
    const runB = await transformMain(
      scopedSource,
      filename,
      optionsB,
      createPluginContext(),
      false,
      false,
    )
    const secondA = await transformMain(
      scopedSource,
      filename,
      optionsA,
      createPluginContext(),
      false,
      false,
    )

    expect(runB?.code).not.toBe(firstA?.code)
    expect(secondA?.code).toBe(firstA?.code)
  })
})
