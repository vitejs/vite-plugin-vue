import { expect, test } from 'vitest'
import { page } from '~utils'

test('respects the tsconfig option when compiling SFC TypeScript', async () => {
  expect(await page.textContent('#app')).toBe('Hello from TypeScript')
})
