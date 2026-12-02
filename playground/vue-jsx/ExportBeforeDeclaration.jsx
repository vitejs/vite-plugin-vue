import { defineComponent, ref } from 'vue'

export { ExportBeforeDeclaration }

const ExportBeforeDeclaration = defineComponent(() => {
  const count = ref(7)
  const inc = () => count.value++

  return () => (
    <button class="export-before-declaration" onClick={inc}>
      export before declaration {count.value}
    </button>
  )
})
