import { expect, test } from 'vitest'
import { getColor } from '~utils'

test('applies .ce.vue styles when custom elements are disabled', async () => {
  expect(await getColor('.badge')).toBe('red')
})
