import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  type Plugin,
  type Rollup,
  createBuilder,
  normalizePath,
  resolveConfig,
} from 'vite'
import { describe, expect, it } from 'vitest'
import vueJsx from '../src/index'

function createFixture(
  onTestFinished: (fn: () => void) => void,
  tsxSource: string,
) {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'plugin-vue-jsx-env-sourcemap-'),
  )
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))

  const compFile = normalizePath(path.join(root, 'Comp.tsx'))
  const entryFile = normalizePath(path.join(root, 'entry.ts'))
  fs.writeFileSync(compFile, tsxSource)
  fs.writeFileSync(entryFile, `export { default } from './Comp.tsx'\n`)

  return { root, compFile, entryFile }
}

function envBuild(entryFile: string, sourcemap: boolean | 'inline' | 'hidden') {
  return {
    sourcemap,
    rollupOptions: {
      input: entryFile,
      external: ['vue'],
    },
  }
}

function spyTransformResults(plugin: Plugin, targetFile: string) {
  const resultsByEnv = new Map<
    string,
    { code: string; map: Rollup.SourceMapInput | null | undefined }
  >()
  const transformHook = plugin.transform as {
    filter?: unknown
    handler: (
      this: any,
      code: string,
      id: string,
      opt?: { ssr?: boolean },
    ) => Promise<any>
  }
  const origHandler = transformHook.handler
  transformHook.handler = async function (code, id, opt) {
    const result = await origHandler.call(this, code, id, opt)
    if (normalizePath(id) === targetFile && result) {
      resultsByEnv.set(this.environment?.name ?? 'unknown', {
        code: result.code,
        map: result.map,
      })
    }
    return result
  }
  return resultsByEnv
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
  const tsxSource = [
    "import { defineComponent } from 'vue'",
    '',
    'export default defineComponent({',
    '  setup() {',
    "    const msg: string = 'hello'",
    '    return () => <div>{msg}</div>',
    '  },',
    '})',
    '',
  ].join('\n')

  it('generates JSX sourcemaps only for environments with build.sourcemap enabled', async ({
    onTestFinished,
  }) => {
    const { root, compFile, entryFile } = createFixture(
      onTestFinished,
      tsxSource,
    )
    const plugin = vueJsx()
    const transformResults = spyTransformResults(plugin, compFile)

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

    expect(getMainChunk(clientOut).map).toBeNull()
    const ssrChunk = getMainChunk(ssrOut)
    expect(ssrChunk.map).not.toBeNull()

    expect(transformResults.get('client')?.map).toBeNull()
    const ssrMap = transformResults.get('ssr')
      ?.map as Rollup.ExistingRawSourceMap
    expect(ssrMap).not.toBeNull()
    expect(ssrMap.sources).toContain(compFile)
    expect(ssrMap.mappings.length).toBeGreaterThan(0)
  })

  it('omits JSX sourcemaps for build.sourcemap: false when top-level is true and supports hidden/inline', async ({
    onTestFinished,
  }) => {
    const { root, compFile, entryFile } = createFixture(
      onTestFinished,
      tsxSource,
    )
    const plugin = vueJsx()
    const transformResults = spyTransformResults(plugin, compFile)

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
        ssr: { build: envBuild(entryFile, 'hidden') },
        worker: { build: envBuild(entryFile, 'inline') },
      },
    })

    await builder.build(builder.environments.client)
    await builder.build(builder.environments.ssr)
    await builder.build(builder.environments.worker)

    expect(transformResults.get('client')?.map).toBeNull()

    const ssrResult = transformResults.get('ssr')!
    expect((ssrResult.map as Rollup.ExistingRawSourceMap)?.sources).toContain(
      compFile,
    )
    expect(ssrResult.code).not.toContain('sourceMappingURL')

    const workerResult = transformResults.get('worker')!
    expect(
      (workerResult.map as Rollup.ExistingRawSourceMap)?.sources,
    ).toContain(compFile)
    expect(workerResult.code).not.toContain('sourceMappingURL')
  })

  it('keeps dev sourcemaps enabled and falls back when this.environment is unavailable', async ({
    onTestFinished,
  }) => {
    const { root, compFile } = createFixture(onTestFinished, tsxSource)

    const servePlugin = vueJsx()
    await resolveConfig(
      {
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [servePlugin],
        build: { sourcemap: false },
      },
      'serve',
    )
    const serveTransform = (
      servePlugin.transform as { handler: (this: any, ...args: any[]) => any }
    ).handler
    const serveResult = await serveTransform.call(
      {
        environment: {
          config: { command: 'serve', build: { sourcemap: false } },
        },
      },
      tsxSource,
      compFile,
    )
    expect(serveResult?.map?.sources).toContain(compFile)

    const buildPlugin = vueJsx()
    await resolveConfig(
      {
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [buildPlugin],
        build: { sourcemap: true },
      },
      'build',
    )
    const buildTransform = (
      buildPlugin.transform as { handler: (this: any, ...args: any[]) => any }
    ).handler
    const environmentResult = await buildTransform.call(
      {
        environment: {
          config: { command: 'build', build: { sourcemap: false } },
        },
      },
      tsxSource,
      compFile,
    )
    expect(environmentResult).toBeDefined()
    expect(environmentResult.map).toBeNull()

    const fallbackResult = await buildTransform.call({}, tsxSource, compFile)
    expect(fallbackResult?.map?.sources).toContain(compFile)
  })
})
