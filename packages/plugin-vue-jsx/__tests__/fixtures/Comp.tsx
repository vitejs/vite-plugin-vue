import { defineComponent } from 'vue'

export default defineComponent({
  setup() {
    function fail(): never {
      throw new Error('error from TSX')
    }
    return () => <button onClick={fail}>hello</button>
  },
})
