import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: './src/index.ts',
  dts: {
    generator: 'tsgo',
    tsgo: {
      moduleUrl: import.meta.resolve('@typescript/native'),
    },
  },
})
