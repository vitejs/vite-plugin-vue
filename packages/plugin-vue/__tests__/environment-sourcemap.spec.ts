import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping'
import {
  type Plugin,
  type Rollup,
  createBuilder,
  normalizePath,
  resolveConfig,
} from 'vite'
import { describe, expect, it, vi } from 'vitest'
import vue, { type ResolvedOptions } from '../src/index'
import { resolveCompiler } from '../src/compiler'
import {
  getDescriptor,
  invalidateDescriptor,
} from '../src/utils/descriptorCache'

function createFixture(
  onTestFinished: (fn: () => void) => void,
  sfcSource: string,
  extraFiles?: Record<string, string>,
) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'plugin-vue-env-sourcemap-'),
  )
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))

  const compFile = normalizePath(path.join(root, 'Comp.vue'))
  const entryFile = normalizePath(path.join(root, 'entry.ts'))
  fs.writeFileSync(compFile, sfcSource)
  fs.writeFileSync(entryFile, `export { default } from './Comp.vue'\n`)
  if (extraFiles) {
    for (const [rel, content] of Object.entries(extraFiles)) {
      fs.writeFileSync(path.join(root, rel), content)
    }
  }

  return { root, compFile, entryFile }
}

function envBuild(entryFile: string, sourcemap: boolean | 'inline' | 'hidden') {
  return {
    sourcemap,
    rollupOptions: {
      input: entryFile,
      external: ['vue', 'vue/server-renderer'],
    },
  }
}

function spyBlockLoadMaps(plugin: Plugin) {
  const mapsByEnv = new Map<
    string,
    Array<{ id: string; map: Rollup.SourceMapInput | undefined }>
  >()
  const loadHook = plugin.load as {
    filter?: unknown
    handler: (this: any, id: string, opt?: { ssr?: boolean }) => any
  }
  const origHandler = loadHook.handler
  loadHook.handler = function (id, opt) {
    const result = origHandler.call(this, id, opt)
    if (id.includes('?vue&')) {
      const envName = this.environment?.name ?? 'unknown'
      const list = mapsByEnv.get(envName) ?? []
      list.push({
        id,
        map:
          typeof result === 'object' && result != null ? result.map : undefined,
      })
      mapsByEnv.set(envName, list)
    }
    return result
  }
  return mapsByEnv
}

function getMainChunk(output: Rollup.RollupOutput | Rollup.RollupOutput[]) {
  const outputs = Array.isArray(output) ? output : [output]
  const chunk = outputs
    .flatMap((o) => o.output)
    .find(
      (item): item is Rollup.OutputChunk =>
        item.type === 'chunk' && item.isEntry,
    )
  expect(chunk).toBeDefined()
  return chunk!
}

describe('per-environment build.sourcemap', () => {
  const sfcWithScriptSetupTs = [
    '<template>',
    '  <div>{{ msg }}</div>',
    '</template>',
    '',
    '<script setup lang="ts">',
    "const msg: string = 'hello'",
    'function fail(): never {',
    "  throw new Error('boom-from-script-setup')",
    '}',
    'defineExpose({ fail })',
    '</script>',
    '',
    '<style>',
    '.box { color: red; }',
    '</style>',
    '',
  ].join('\n')

  it('generates SFC sourcemaps only for environments with build.sourcemap enabled', async ({
    onTestFinished,
  }) => {
    const { root, compFile, entryFile } = createFixture(
      onTestFinished,
      sfcWithScriptSetupTs,
    )
    const plugin = vue()
    const loadMaps = spyBlockLoadMaps(plugin)

    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      builder: { sharedConfigBuild: true },
      build: {
        write: false,
        minify: false,
        sourcemap: false,
      },
      environments: {
        client: { build: envBuild(entryFile, false) },
        ssr: { build: envBuild(entryFile, true) },
      },
    })

    const clientOut = (await builder.build(
      builder.environments.client,
    )) as Rollup.RollupOutput
    const ssrOut = (await builder.build(
      builder.environments.ssr,
    )) as Rollup.RollupOutput

    const clientChunk = getMainChunk(clientOut)
    const ssrChunk = getMainChunk(ssrOut)

    expect(clientChunk.map).toBeNull()
    expect(ssrChunk.map).not.toBeNull()

    const clientScriptLoad = loadMaps
      .get('client')
      ?.find((entry) => entry.id.includes('type=script'))
    const ssrScriptLoad = loadMaps
      .get('ssr')
      ?.find((entry) => entry.id.includes('type=script'))

    expect(clientScriptLoad).toBeDefined()
    expect(clientScriptLoad!.map).toBeUndefined()

    expect(ssrScriptLoad).toBeDefined()
    expect(ssrScriptLoad!.map).toBeDefined()
    expect(
      (ssrScriptLoad!.map as Rollup.ExistingRawSourceMap).sources,
    ).toContain(compFile)

    const tracer = new TraceMap(ssrChunk.map as any)
    const lines = ssrChunk.code.split('\n')
    const throwLineIndex = lines.findIndex((line) =>
      line.includes('boom-from-script-setup'),
    )
    expect(throwLineIndex).toBeGreaterThan(-1)
    const throwCol = lines[throwLineIndex].indexOf('throw')
    const pos = originalPositionFor(tracer, {
      line: throwLineIndex + 1,
      column: throwCol,
    })
    expect(pos.source).toMatch(/Comp\.vue$/)
    expect(pos.line).toBe(8)
  })

  it('generates sourcemaps for inlined JS <script setup> and external <template src> per environment', async ({
    onTestFinished,
  }) => {
    const sfcWithJsSetupAndTemplateSrc = [
      '<template src="./tpl.html"></template>',
      '',
      '<script setup>',
      "const msg = 'hello'",
      'function fail() {',
      "  throw new Error('boom-from-js-setup')",
      '}',
      'defineExpose({ fail })',
      '</script>',
      '',
    ].join('\n')

    const { root, entryFile } = createFixture(
      onTestFinished,
      sfcWithJsSetupAndTemplateSrc,
      { 'tpl.html': '<div>\n  <span>{{ msg }}</span>\n</div>\n' },
    )
    const plugin = vue()
    const templateTransformMaps = new Map<string, unknown>()
    const transformHook = plugin.transform as {
      filter?: unknown
      handler: (
        this: any,
        code: string,
        id: string,
        opt?: { ssr?: boolean },
      ) => any
    }
    const origTransform = transformHook.handler
    transformHook.handler = async function (code, id, opt) {
      const res = await origTransform.call(this, code, id, opt)
      if (id.includes('type=template')) {
        templateTransformMaps.set(this.environment?.name ?? 'unknown', res?.map)
      }
      return res
    }

    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      builder: { sharedConfigBuild: true },
      build: {
        write: false,
        minify: false,
        sourcemap: false,
      },
      environments: {
        client: { build: envBuild(entryFile, false) },
        ssr: { build: envBuild(entryFile, 'hidden') },
      },
    })

    const clientOut = (await builder.build(
      builder.environments.client,
    )) as Rollup.RollupOutput
    const ssrOut = (await builder.build(
      builder.environments.ssr,
    )) as Rollup.RollupOutput

    expect(getMainChunk(clientOut).map).toBeNull()
    const ssrChunk = getMainChunk(ssrOut)
    expect(ssrChunk.map).not.toBeNull()

    const tracer = new TraceMap(ssrChunk.map as any)
    const lines = ssrChunk.code.split('\n')
    const throwLineIndex = lines.findIndex((line) =>
      line.includes('boom-from-js-setup'),
    )
    expect(throwLineIndex).toBeGreaterThan(-1)
    const pos = originalPositionFor(tracer, {
      line: throwLineIndex + 1,
      column: lines[throwLineIndex].indexOf('throw'),
    })
    expect(pos.source).toMatch(/Comp\.vue$/)
    expect(pos.line).toBe(6)

    expect(templateTransformMaps.get('client')).toBeUndefined()
    expect(
      (templateTransformMaps.get('ssr') as Rollup.ExistingRawSourceMap)
        ?.sources,
    ).toContain(normalizePath(path.join(root, 'tpl.html')))
  })

  it('omits SFC sourcemaps for an environment with build.sourcemap: false when top-level is true', async ({
    onTestFinished,
  }) => {
    const { root, compFile, entryFile } = createFixture(
      onTestFinished,
      sfcWithScriptSetupTs,
    )
    const plugin = vue()
    const loadMaps = spyBlockLoadMaps(plugin)

    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      builder: { sharedConfigBuild: true },
      build: {
        write: false,
        minify: false,
        sourcemap: true,
      },
      environments: {
        client: { build: envBuild(entryFile, false) },
        ssr: { build: envBuild(entryFile, true) },
      },
    })

    await builder.build(builder.environments.client)
    await builder.build(builder.environments.ssr)

    const clientScriptLoad = loadMaps
      .get('client')
      ?.find((entry) => entry.id.includes('type=script'))
    const ssrScriptLoad = loadMaps
      .get('ssr')
      ?.find((entry) => entry.id.includes('type=script'))

    expect(clientScriptLoad?.map).toBeUndefined()
    expect(
      (ssrScriptLoad?.map as Rollup.ExistingRawSourceMap)?.sources,
    ).toContain(compFile)
  })

  it('keeps descriptor and script caches isolated across interleaved environment builds', async ({
    onTestFinished,
  }) => {
    const sfcNormalScript = [
      '<template>',
      '  <div>{{ msg }}</div>',
      '</template>',
      '',
      '<script lang="ts">',
      'export default {',
      '  data() {',
      "    return { msg: 'hello' as string }",
      '  },',
      '}',
      '</script>',
      '',
      '<style>',
      '.box { color: red; }',
      '</style>',
      '',
    ].join('\n')

    const { root, compFile, entryFile } = createFixture(
      onTestFinished,
      sfcNormalScript,
    )
    const plugin = vue()

    let releaseEnvA!: () => void
    let releaseEnvBLoad!: () => void
    const envBMainDone = new Promise<void>((resolve) => {
      releaseEnvA = resolve
    })
    const envAMainDone = new Promise<void>((resolve) => {
      releaseEnvBLoad = resolve
    })

    const transformHook = plugin.transform as {
      filter?: unknown
      handler: (
        this: any,
        code: string,
        id: string,
        opt?: { ssr?: boolean },
      ) => any
    }
    const origTransform = transformHook.handler
    transformHook.handler = async function (code, id, opt) {
      if (id === compFile && this.environment?.name === 'envA') {
        await envBMainDone
        const result = await origTransform.call(this, code, id, opt)
        releaseEnvBLoad()
        return result
      }
      const result = await origTransform.call(this, code, id, opt)
      if (id === compFile && this.environment?.name === 'envB') {
        releaseEnvA()
      }
      return result
    }

    const loadMaps = new Map<
      string,
      Array<{ id: string; map: Rollup.SourceMapInput | undefined }>
    >()
    const loadHook = plugin.load as {
      filter?: unknown
      handler: (this: any, id: string, opt?: { ssr?: boolean }) => any
    }
    const origLoad = loadHook.handler
    loadHook.handler = async function (id, opt) {
      if (id.includes('?vue&') && this.environment?.name === 'envB') {
        await envAMainDone
      }
      const result = await origLoad.call(this, id, opt)
      if (id.includes('?vue&')) {
        const envName = this.environment?.name ?? 'unknown'
        const list = loadMaps.get(envName) ?? []
        list.push({
          id,
          map:
            typeof result === 'object' && result != null
              ? result.map
              : undefined,
        })
        loadMaps.set(envName, list)
      }
      return result
    }

    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      builder: { sharedConfigBuild: true },
      build: {
        write: false,
        minify: false,
        sourcemap: false,
      },
      environments: {
        envA: { build: envBuild(entryFile, false) },
        envB: { build: envBuild(entryFile, true) },
      },
    })

    const [outB, outA] = (await Promise.all([
      builder.build(builder.environments.envB),
      builder.build(builder.environments.envA),
    ])) as [Rollup.RollupOutput, Rollup.RollupOutput]

    expect(getMainChunk(outA).map).toBeNull()
    const chunkB = getMainChunk(outB)
    expect(chunkB.map).not.toBeNull()

    for (const block of loadMaps.get('envA') ?? []) {
      expect(block.map).toBeUndefined()
    }
    const envBScript = loadMaps
      .get('envB')
      ?.find((entry) => entry.id.includes('type=script'))
    const envBStyle = loadMaps
      .get('envB')
      ?.find((entry) => entry.id.includes('type=style'))
    expect((envBScript?.map as Rollup.ExistingRawSourceMap)?.sources).toContain(
      compFile,
    )
    expect((envBStyle?.map as Rollup.ExistingRawSourceMap)?.sources).toContain(
      compFile,
    )
  })

  it('respects per-environment build.sourcemap in shouldTransformCachedModule and keeps dev sourcemaps on', async () => {
    const plugin = vue()
    await resolveConfig(
      {
        configFile: false,
        logLevel: 'silent',
        plugins: [plugin],
        build: { sourcemap: false, watch: {} },
      },
      'build',
    )

    const shouldTransform = plugin.shouldTransformCachedModule as (
      this: any,
      opts: { id: string },
    ) => boolean

    expect(
      shouldTransform.call(
        {
          environment: {
            config: {
              command: 'build',
              build: { sourcemap: true, watch: {} },
            },
          },
        },
        { id: '/Comp.vue?vue&type=script&lang.ts' },
      ),
    ).toBe(true)

    expect(
      shouldTransform.call(
        {
          environment: {
            config: {
              command: 'build',
              build: { sourcemap: false, watch: {} },
            },
          },
        },
        { id: '/Comp.vue?vue&type=script&lang.ts' },
      ),
    ).toBe(false)

    expect(
      shouldTransform.call({}, { id: '/Comp.vue?vue&type=script&lang.ts' }),
    ).toBe(false)

    const servePlugin = vue()
    await resolveConfig(
      {
        configFile: false,
        logLevel: 'silent',
        plugins: [servePlugin],
        build: { sourcemap: false },
      },
      'serve',
    )
    const root = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'plugin-vue-serve-sm-'),
    )
    try {
      const compFile = normalizePath(path.join(root, 'Comp.vue'))
      fs.writeFileSync(compFile, sfcWithScriptSetupTs)
      const transformHandler = (
        servePlugin.transform as { handler: (this: any, ...args: any[]) => any }
      ).handler
      const result = await transformHandler.call(
        {
          warn: vi.fn(),
          error: vi.fn(),
          environment: {
            config: {
              command: 'serve',
              build: { sourcemap: false },
              server: { fs: { strict: false } },
            },
          },
        },
        sfcWithScriptSetupTs,
        compFile,
      )
      expect(result.map?.sources).toContain(compFile)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('falls back to options.sourceMap when this.environment is unavailable', async ({
    onTestFinished,
  }) => {
    const { root, compFile } = createFixture(
      onTestFinished,
      sfcWithScriptSetupTs,
    )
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

    const ctx = {
      warn: vi.fn(),
      error: vi.fn((err: unknown) => {
        throw err
      }),
      addWatchFile: vi.fn(),
    }

    const transformHandler = (
      plugin.transform as { handler: (this: any, ...args: any[]) => any }
    ).handler
    const loadHandler = (
      plugin.load as { handler: (this: any, ...args: any[]) => any }
    ).handler

    await transformHandler.call(ctx, sfcWithScriptSetupTs, compFile)
    const loaded = loadHandler.call(
      ctx,
      `${compFile}?vue&type=script&setup=true&lang.ts`,
    )
    expect(loaded?.map?.sources).toContain(compFile)
  })

  it('invalidates both sourcemap and non-sourcemap descriptor cache entries', ({
    onTestFinished,
  }) => {
    const { root, compFile } = createFixture(
      onTestFinished,
      sfcWithScriptSetupTs,
    )
    const baseOptions = {
      root,
      compiler: resolveCompiler(root),
      isProduction: true,
      cssDevSourcemap: false,
    }
    const variants = [false, true].map(
      (sourceMap) => ({ ...baseOptions, sourceMap }) as ResolvedOptions,
    )
    onTestFinished(() => invalidateDescriptor(compFile))

    for (const options of variants) {
      expect(getDescriptor(compFile, options, undefined)!.source).toBe(
        sfcWithScriptSetupTs,
      )
    }

    const updated = sfcWithScriptSetupTs.replace('hello', 'updated')
    fs.writeFileSync(compFile, updated)
    invalidateDescriptor(compFile)

    for (const options of variants) {
      const descriptor = getDescriptor(compFile, options, undefined)!
      expect(descriptor.source).toBe(updated)
      expect(descriptor.scriptSetup!.content).toContain("'updated'")
    }
  })
})
