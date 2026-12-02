import { defineComponent, ref } from 'vue'

export default defineComponent({
  setup() {
    return {
      msg: ref('hello from safe src'),
    }
  },
})
