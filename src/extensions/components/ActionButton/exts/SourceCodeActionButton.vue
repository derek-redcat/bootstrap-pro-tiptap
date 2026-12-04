<script setup lang="ts">
import { computed, unref } from 'vue'
import { useTiptapStore } from '@/hooks'

import ActionButton from '../src/index.vue'
import { extActionButtonProps } from '../src/props'

const props = defineProps(extActionButtonProps)
const { isSourceMode, toggleSourceMode } = useTiptapStore()!

const tooltip = computed(() => unref(props.t)('editor.sourceCode.tooltip'))
</script>

<template>
  <ActionButton
    :editor="editor"
    icon="sourceCode"
    :tooltip="tooltip"
    allow-in-source-mode
    :is-active="() => isSourceMode"
    :action="toggleSourceMode"
  />
</template>
