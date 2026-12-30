<template>
  <button @click="fail">hello</button>
</template>

<script setup lang="ts">
function fail(): never {
  throw new Error('error from TypeScript')
}
defineExpose({ fail })
</script>
