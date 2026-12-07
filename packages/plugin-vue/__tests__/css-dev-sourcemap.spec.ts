import { describe, expect, it } from 'vitest'
import { type InlineConfig, resolveConfig } from 'vite'
import vuePlugin from '../src/index'

async function resolveCssDevSourcemap(config: InlineConfig) {
  const plugin = vuePlugin()
  await resolveConfig(
    { configFile: false, logLevel: 'silent', plugins: [plugin], ...config },
    'serve',
  )
  return plugin.api!.options.cssDevSourcemap
}

describe('cssDevSourcemap', () => {
  it('is off by default', async () => {
    expect(await resolveCssDevSourcemap({})).toBe(false)
  })

  it('enables CSS sourcemaps when dev.sourcemap is true', async () => {
    expect(await resolveCssDevSourcemap({ dev: { sourcemap: true } })).toBe(
      true,
    )
  })

  it('follows dev.sourcemap.css', async () => {
    expect(
      await resolveCssDevSourcemap({ dev: { sourcemap: { css: true } } }),
    ).toBe(true)
  })

  it('follows the deprecated css.devSourcemap', async () => {
    expect(await resolveCssDevSourcemap({ css: { devSourcemap: true } })).toBe(
      true,
    )
  })

  it('prefers dev.sourcemap.css over css.devSourcemap', async () => {
    expect(
      await resolveCssDevSourcemap({
        css: { devSourcemap: true },
        dev: { sourcemap: { css: false } },
      }),
    ).toBe(false)
  })
})
