import path from 'node:path'
import { defineConfig } from 'tsdown'
import licensePlugin from '../../scripts/rollupLicensePlugin.ts'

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
  plugins: [
    licensePlugin(
      path.resolve(import.meta.dirname, './LICENSE'),
      '@vitejs/plugin-vue license',
      '@vitejs/plugin-vue',
    ),
  ],
})
