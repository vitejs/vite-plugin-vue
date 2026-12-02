import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: './src/index.ts',
  dts: {
    generator: 'tsgo',
    tsgo: {
      moduleUrl: import.meta.resolve('@typescript/native'),
    },
  },
  deps: {
    onlyBundle: [
      'slash',
      '@jridgewell/sourcemap-codec',
      '@jridgewell/resolve-uri',
      '@jridgewell/trace-mapping',
      '@jridgewell/gen-mapping',
      'obug',
    ],
  },
})
