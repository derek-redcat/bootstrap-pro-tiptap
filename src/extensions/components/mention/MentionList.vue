<script setup lang="ts">
import type { MentionNodeAttrs } from '@tiptap/extension-mention'
import type { SuggestionKeyDownProps } from '@tiptap/suggestion'

import { BListGroup, BListGroupItem, BSpinner } from 'bootstrap-vue-next'
import { ref, useTemplateRef, watch } from 'vue'

import { useLocale } from '@/locales'

/**
 * A suggestion: the attributes of the mention node it inserts, plus an optional line of detail
 * shown under the label in the list only (e.g. to tell apart people with the same name).
 */
interface MentionItem extends MentionNodeAttrs {
  description?: string | null
}

interface Props {
  /** The matching items */
  items: MentionItem[]
  /** Inserts the mention for the chosen item */
  command: (item: MentionItem) => void
  /** Whether the items are still being fetched */
  loading?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
})

const { t } = useLocale()

const selectedIndex = ref(0)
const list = useTemplateRef<HTMLElement>('list')

watch(() => props.items, () => {
  selectedIndex.value = 0
})

/**
 * Keeps the highlighted item visible as the arrow keys move it past the list's max-height.
 * Scrolls the list only, never the page, so the editor stays put.
 */
function scrollSelectedIntoView() {
  const active = list.value?.querySelector<HTMLElement>('.active')

  if (!list.value || !active)
    return

  const listRect = list.value.getBoundingClientRect()
  const itemRect = active.getBoundingClientRect()

  if (itemRect.top < listRect.top)
    list.value.scrollTop -= listRect.top - itemRect.top
  else if (itemRect.bottom > listRect.bottom)
    list.value.scrollTop += itemRect.bottom - listRect.bottom
}

watch([selectedIndex, () => props.items], scrollSelectedIntoView, { flush: 'post' })

function selectItem(index: number) {
  const item = props.items[index]

  if (item)
    props.command(item)
}

function move(step: number) {
  const count = props.items.length

  if (count)
    selectedIndex.value = (selectedIndex.value + step + count) % count
}

/**
 * Handles navigation keys while the suggestion is open; called by the Mention extension.
 * Returns true when the key was consumed so the editor does not also act on it.
 */
function onKeyDown({ event }: SuggestionKeyDownProps): boolean {
  switch (event.key) {
    case 'ArrowUp':
      move(-1)
      return true
    case 'ArrowDown':
      move(1)
      return true
    case 'Enter':
    case 'Tab':
      if (!props.items.length)
        return false

      selectItem(selectedIndex.value)
      return true
    default:
      return false
  }
}

defineExpose({ onKeyDown })
</script>

<template>
  <div ref="list" class="bpt-mention-list shadow-sm">
    <BListGroup>
      <BListGroupItem
        v-for="(item, index) in items"
        :key="item.id ?? index"
        button
        :active="index === selectedIndex"
        class="py-1 px-2"
        @mousedown.prevent
        @click="selectItem(index)"
      >
        <div>{{ item.label ?? item.id }}</div>
        <small v-if="item.description" class="bpt-mention-description">{{ item.description }}</small>
      </BListGroupItem>
      <BListGroupItem v-if="loading && !items.length" class="py-1 px-2 text-body-secondary">
        <BSpinner small />
      </BListGroupItem>
      <BListGroupItem v-else-if="!items.length" class="py-1 px-2 text-body-secondary">
        {{ t('editor.mention.empty') }}
      </BListGroupItem>
    </BListGroup>
  </div>
</template>

<style lang="scss" scoped>
.bpt-mention-list {
  z-index: var(--bs-popover-zindex, 1070);
  min-width: 12rem;
  max-height: 15rem;
  overflow-y: auto;
  border-radius: var(--bs-border-radius);
}

.bpt-mention-description {
  opacity: 0.75;
}
</style>
