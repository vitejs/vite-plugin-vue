import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // The tsconfig in src references a missing file to catch accidental discovery.
  tsconfig: './tsconfig.vite.json',
})
