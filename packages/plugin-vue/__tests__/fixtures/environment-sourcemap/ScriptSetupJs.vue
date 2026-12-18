<template src="./template.html" />

<script setup>
const message = 'hello'
function fail() {
  throw new Error('error from script setup')
}
defineExpose({ fail })
</script>
