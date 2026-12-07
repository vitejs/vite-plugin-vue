import { beforeAll, describe, expect, test } from 'vitest'
import { isServe, page, viteTestUrl } from '~utils'

beforeAll(async () => {
  // index.html lives at <root>/src/ so it can sit inside server.fs.allow
  const base = viteTestUrl.endsWith('/') ? viteTestUrl : viteTestUrl + '/'
  await page.goto(base + 'src/')
})

test('safe script src> renders inside fs.allow', async () => {
  await expect
    .poll(() => page.textContent('.safe-msg'))
    .toBe('hello from safe src')
})

const variants = [
  { variantId: '', variantName: 'normal' },
  { variantId: '-fs', variantName: '/@fs/' },
] as const
type VariantId = (typeof variants)[number]['variantId']
const cases: ReadonlyArray<{
  testId: string
  status: string | string[]
  content: string | RegExp
  skipVariants?: ReadonlyArray<VariantId>
}> = [
  { testId: 'safe-script', status: '200', content: /hello from safe src/ },
  {
    testId: 'unsafe-in-root-script',
    status: '403',
    content: /403 Restricted/,
  },
  {
    testId: 'unsafe-outside-script',
    status: '403',
    content: /403 Restricted/,
    skipVariants: [''],
  },
  {
    testId: 'unsafe-in-root-descriptor',
    status: '403',
    content: /403 Restricted/,
  },
  {
    testId: 'unsafe-outside-descriptor',
    status: '403',
    content: /403 Restricted/,
    skipVariants: [''],
  },
]

describe.skipIf(!isServe)('?vue&src is gated by server.fs.allow', () => {
  for (const { testId: id, status, content, skipVariants } of cases) {
    for (const { variantId, variantName } of variants) {
      if (skipVariants?.includes(variantId)) {
        continue
      }

      test.concurrent(`${id} (${variantName})`, async ({ expect }) => {
        const baseSelector = `.fetch${variantId}-${id}`
        const actualStatus = expect.poll(() =>
          page.textContent(`${baseSelector}-status`),
        )
        const actualContent = expect.poll(() =>
          page.textContent(`${baseSelector}-content`),
        )

        if (typeof status === 'string') {
          await actualStatus.toBe(status)
        } else {
          await actualStatus.toBeOneOf(status)
        }

        if (typeof content === 'string') {
          await actualContent.toBe(content)
        } else {
          await actualContent.toMatch(content)
        }
      })
    }
  }
})
