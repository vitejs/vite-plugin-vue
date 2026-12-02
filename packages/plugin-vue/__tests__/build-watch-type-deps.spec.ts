import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Rollup, build } from 'vite'
import vuePlugin from '../src/index'

type Watcher = Rollup.RollupWatcher

let root: string
let watcher: Watcher | undefined

beforeEach(() => {
  // realpath since the temp dir is a symlink on macOS
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-vue-watch-')),
  )
})

afterEach(async () => {
  await watcher?.close()
  watcher = undefined
  fs.rmSync(root, { recursive: true, force: true })
})

function write(file: string, content: string) {
  const filename = path.join(root, file)
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  fs.writeFileSync(filename, content)
}

function waitForBuild(watcher: Watcher) {
  return new Promise<void>((resolve, reject) => {
    const listener = (event: Rollup.RollupWatcherEvent) => {
      if (event.code === 'END') {
        watcher.off('event', listener)
        resolve()
      } else if (event.code === 'ERROR') {
        watcher.off('event', listener)
        reject(event.error)
      }
    }
    watcher.on('event', listener)
  })
}

async function startWatch() {
  watcher = (await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [
      vuePlugin({
        script: {
          // typescript 7 does not expose `ts.sys`, which the compiler falls
          // back to for resolving imported types
          fs: {
            fileExists: fs.existsSync,
            readFile: (file) => fs.readFileSync(file, 'utf-8'),
            realpath: fs.realpathSync,
          },
        },
      }),
    ],
    build: {
      watch: {},
      minify: false,
      lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'out.js' },
      rollupOptions: { external: ['vue'] },
    },
  })) as Watcher
  await waitForBuild(watcher)
  return watcher
}

function readProps() {
  const output = fs.readFileSync(path.join(root, 'dist/out.js'), 'utf-8')
  const props = output.match(/props: \{([\s\S]*?)\n\t\}/)![1]
  return [...props.matchAll(/(\w+): \{/g)].map((m) => m[1])
}

async function editAndRebuild(watcher: Watcher, file: string, content: string) {
  // give the watcher time to settle after the previous build
  await new Promise((resolve) => setTimeout(resolve, 300))
  const rebuilt = waitForBuild(watcher)
  write(file, content)
  await rebuilt
}

describe('build --watch with imported prop types', () => {
  beforeEach(() => {
    write(
      'src/Button.vue',
      `<script setup lang="ts">
import type { ButtonProps } from './types'

defineProps<ButtonProps>()
</script>

<template>
  <button>{{ label }}</button>
</template>
`,
    )
    write(
      'src/types.ts',
      `export interface ButtonProps {\n  label: string\n}\n`,
    )
  })

  // #563
  it('rebuilds when a file that is only imported for its types changes', async () => {
    write('src/index.ts', `export { default as Button } from './Button.vue'\n`)

    const watcher = await startWatch()
    expect(readProps()).toStrictEqual(['label'])

    await editAndRebuild(
      watcher,
      'src/types.ts',
      `export interface ButtonProps {\n  label: string\n  size: number\n}\n`,
    )
    expect(readProps()).toStrictEqual(['label', 'size'])
  })

  it('updates the props when the type file is also part of the module graph', async () => {
    write(
      'src/index.ts',
      `export { default as Button } from './Button.vue'\nexport * from './types'\n`,
    )

    const watcher = await startWatch()
    expect(readProps()).toStrictEqual(['label'])

    await editAndRebuild(
      watcher,
      'src/types.ts',
      `export interface ButtonProps {\n  label: string\n  size: number\n}\n`,
    )
    expect(readProps()).toStrictEqual(['label', 'size'])
  })

  it('follows types that are imported by the type file', async () => {
    write('src/index.ts', `export { default as Button } from './Button.vue'\n`)
    write('src/base.ts', `export interface BaseProps {\n  label: string\n}\n`)
    write(
      'src/types.ts',
      `import type { BaseProps } from './base'\n\nexport interface ButtonProps extends BaseProps {}\n`,
    )

    const watcher = await startWatch()
    expect(readProps()).toStrictEqual(['label'])

    await editAndRebuild(
      watcher,
      'src/base.ts',
      `export interface BaseProps {\n  label: string\n  size: number\n}\n`,
    )
    expect(readProps()).toStrictEqual(['label', 'size'])
  })
})
