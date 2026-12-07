<script setup lang="ts">
import type { Editor as CoreEditor } from '@tiptap/core'
import type { AnyExtension, EditorOptions } from '@tiptap/vue-3'
import type { BootstrapTiptapOnChange } from '@/type'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import { computed, nextTick, onBeforeUnmount, provide, ref, toRef, unref, useAttrs, watch } from 'vue'

import { EDITOR_UPDATE_THROTTLE_WAIT_TIME, EDITOR_UPDATE_WATCH_THROTTLE_WAIT_TIME } from '@/constants/define'
import { withoutPendingUploads } from '@/extensions/file-handler'

import { useBsTheme, useMarkdownTheme, useProvideTiptapStore } from '@/hooks'
import { useLocale } from '@/locales'
import { differenceBy, formatHtml, getCssUnitWithDefault, hasExtension, isEqual, throttle } from '@/utils/utils'
import BubbleMenu from './BubbleMenu.vue'
import TipTapToolbar from './TiptapToolbar.vue'

type HandleKeyDown = NonNullable<EditorOptions['editorProps']['handleKeyDown']>
type OnUpdate = NonNullable<EditorOptions['onUpdate']>

interface Props {
  modelValue?: string | object
  markdownTheme?: string | false
  output?: 'html' | 'json' | 'text'
  dark?: boolean
  dense?: boolean
  outlined?: boolean
  flat?: boolean
  disabled?: boolean
  label?: string
  hideToolbar?: boolean
  disableToolbar?: boolean
  hideBubble?: boolean
  removeDefaultWrapper?: boolean
  maxWidth?: string | number
  minHeight?: string | number
  maxHeight?: string | number
  extensions?: AnyExtension[]
  editorClass?: string | string[] | Record<string, any>
  errorMessages?: string | string[] | null
}

interface Emits {
  (event: 'enter'): void
  (event: 'change', value: BootstrapTiptapOnChange): void
  (event: 'update:modelValue', value: Props['modelValue']): void
  (event: 'update:markdownTheme', value: string): void
}

defineOptions({
  inheritAttrs: false,
})

const props = withDefaults(defineProps<Props>(), {
  modelValue: '',
  markdownTheme: undefined,
  output: 'html',
  dark: undefined,
  dense: false,
  outlined: true,
  flat: true,
  disabled: false,
  label: undefined,
  hideToolbar: false,
  disableToolbar: false,
  hideBubble: false,
  removeDefaultWrapper: false,
  maxWidth: undefined,
  minHeight: undefined,
  maxHeight: undefined,
  errorMessages: () => [],

  // Editor
  extensions: () => [],
  editorClass: undefined,
})

const emit = defineEmits<Emits>()
const attrs = useAttrs()

// Track the last value emitted by this component so onValueChange can
// distinguish a parent echoing back our own update vs a genuine
// external change that should overwrite the editor content.
const lastEmittedValue = ref<Props['modelValue']>(props.modelValue)

// Theme is detected from an anchor that stays in place, so it survives the fullscreen teleport to <body>
const anchorRef = ref<HTMLElement | null>(null)
const { isDark, themeAttr } = useBsTheme(anchorRef, () => props.dark)
const { state, isFullscreen, isSourceMode } = useProvideTiptapStore()
const { markdownThemeStyle } = useMarkdownTheme(
  computed(() => props.markdownTheme),
  (value: string) => {
    emit('update:markdownTheme', value)
  },
)

const sortExtensions = computed<AnyExtension[]>(() => {
  const diff = differenceBy(props.extensions, state.extensions, 'name')

  // Override configurations for duplicate extensions
  const exts = state.extensions.map((k, i) => {
    const find = props.extensions.find(ext => ext.name === k.name)
    if (!find)
      return k

    return k.configure(find.options)
  })

  return [...exts, ...diff].map((k, i) => k.configure({ sort: i }))
})

const onUpdate = throttle<OnUpdate>(({ editor }) => {
  // The trailing call can land after the component unmounts, once the editor is destroyed.
  if (editor.isDestroyed)
    return

  const output = getOutput(editor, props.output)

  lastEmittedValue.value = output
  emit('update:modelValue', output)

  emit('change', { editor, output })
}, EDITOR_UPDATE_THROTTLE_WAIT_TIME)

// Source mode: the textarea's HTML, and the HTML it was opened with
const sourceRef = ref<HTMLTextAreaElement | null>(null)
const source = ref('')
let sourceSeed = ''

// Registered before useEditor's own unmount hook, which destroys the editor, so an edit still
// waiting on the throttle, or in the source textarea, is emitted while the editor can be read.
onBeforeUnmount(() => {
  if (unref(isSourceMode))
    applySource()
  onUpdate.flush()
})

const editor = useEditor({
  content: props.modelValue,
  editorProps: {
    handleKeyDown: throttle<HandleKeyDown>((view, event) => {
      if (event.key === 'Enter' && attrs.enter && !event.shiftKey) {
        emit('enter')

        return true
      }

      return false
    }, EDITOR_UPDATE_THROTTLE_WAIT_TIME),
  },
  onUpdate,
  // Blur fires before the click that saves or closes, so that click sees the latest edit.
  onBlur: () => onUpdate.flush(),
  extensions: unref(sortExtensions),
  autofocus: false,
  editable: !props.disabled,
  injectCSS: true,
})

const { t } = useLocale()

/**
 * Parses the edited source into the editor and emits the result. Untouched source is left alone,
 * so opening and closing source mode never rewrites the content.
 */
function applySource() {
  const instance = editor.value
  if (!instance || instance.isDestroyed || source.value === sourceSeed)
    return

  instance.commands.setContent(source.value, { emitUpdate: true })
  sourceSeed = source.value
  onUpdate.flush()
}

/**
 * Shows the editor's own HTML, not the emitted output: an image still uploading keeps its `blob:`
 * URL, so it survives an edit to the source and still gets its uploaded URL.
 */
function openSource(instance: CoreEditor) {
  source.value = instance.isEmpty ? '' : formatHtml(instance.getHTML())
  sourceSeed = source.value
}

const contentDynamicClasses = computed(() => {
  const values: Record<string, any> = {
    __dark: unref(isDark),
    ...unref(markdownThemeStyle),
  }

  return [values, props.editorClass]
})

const hasError = computed<boolean>(() => {
  const value = props.errorMessages
  return Array.isArray(value) ? value.length > 0 : !!value
})

const errorList = computed<string[]>(() => {
  const value = props.errorMessages
  if (!value)
    return []
  return Array.isArray(value) ? value : [value]
})

const contentDynamicStyles = computed(() => {
  const maxWidth = getCssUnitWithDefault(props.maxWidth)

  const maxHeightStyle = {
    maxWidth,
    width: !maxWidth ? undefined : '100%',
    margin: !maxWidth ? undefined : '0 auto',
    backgroundColor: 'var(--bs-body-bg)',
  }
  if (unref(isFullscreen))
    return { height: '100%', overflowY: 'auto', ...maxHeightStyle }

  const minHeight = getCssUnitWithDefault(props.minHeight)
  const maxHeight = getCssUnitWithDefault(props.maxHeight)

  return {
    minHeight,
    maxHeight,
    overflowY: 'auto',
    ...maxHeightStyle,
  }
})

function getOutput(editor: CoreEditor, output: Props['output']) {
  if (props.removeDefaultWrapper) {
    if (output === 'html')
      return editor.isEmpty ? '' : withoutPendingUploads(editor, editor.getHTML())
    if (output === 'json')
      return editor.isEmpty ? {} : editor.getJSON()
    if (output === 'text')
      return editor.isEmpty ? '' : editor.getText()
    return ''
  }

  if (output === 'html')
    return withoutPendingUploads(editor, editor.getHTML())
  if (output === 'json')
    return editor.getJSON()
  if (output === 'text')
    return editor.getText()
  return ''
}

const onValueChange = throttle((val: NonNullable<Props['modelValue']>) => {
  // The trailing call can land after the component unmounts, once the editor is destroyed.
  if (!editor.value || editor.value.isDestroyed)
    return

  const output = getOutput(editor.value, props.output)

  // Skip if the editor already has this content, OR if the incoming value
  // is just the parent echoing back what we emitted. calling setContent
  // would overwrite characters the user typed since the last emission.
  if (isEqual(output, val) || isEqual(lastEmittedValue.value, val))
    return

  const { from, to } = editor.value.state.selection
  editor.value.commands.setContent(val, { emitUpdate: false })
  editor.value.commands.setTextSelection({ from, to })
  // The editor now holds the parent's value, so a later change back to the last emitted value
  // is a real change, not an echo, and must be applied.
  lastEmittedValue.value = val

  // Shows the new content in an open source view, unless the user has edits there to keep.
  if (unref(isSourceMode) && source.value === sourceSeed)
    openSource(editor.value)
}, EDITOR_UPDATE_WATCH_THROTTLE_WAIT_TIME)

const onDisabledChange = (val: boolean) => editor.value?.setEditable(!val)

watch(() => props.modelValue, onValueChange)
// A parent value not yet applied has nowhere to go once the editor is gone.
onBeforeUnmount(() => onValueChange.cancel())
watch(() => props.disabled, onDisabledChange)

watch(isSourceMode, async (inSource) => {
  const instance = editor.value
  if (!instance || instance.isDestroyed)
    return

  if (!inSource) {
    applySource()
    return
  }

  openSource(instance)
  await nextTick()
  sourceRef.value?.focus()
})

provide('disableToolbar', toRef(() => props.disableToolbar))

defineExpose({ editor })
</script>

<template>
  <span ref="anchorRef" class="d-none" aria-hidden="true" />

  <Teleport to="body" :disabled="!isFullscreen">
    <div
      v-if="editor"
      class="bootstrap-pro-tiptap"
      :class="{ dense }"
      :data-bs-theme="isFullscreen ? (isDark ? 'dark' : 'light') : themeAttr"
    >
      <div
        v-bind="$attrs"
        class="card bootstrap-pro-tiptap-editor"
        :class="{
          'bootstrap-pro-tiptap-editor--fullscreen': isFullscreen,
          'bootstrap-pro-tiptap-editor--outlined': outlined,
          'shadow-sm': !flat,
          'border-danger': hasError,
        }"
      >
        <div v-if="label && !isFullscreen" class="card-header fw-semibold">
          {{ label }}
        </div>

        <!-- Toolbar -->
        <TipTapToolbar
          v-if="!hideToolbar"
          class="bootstrap-pro-tiptap-editor__toolbar border-bottom"
          :editor="editor"
        />

        <!-- Edit Mode -->
        <BubbleMenu v-if="!hideBubble" :editor="editor" />

        <!-- Source Mode -->
        <textarea
          v-if="isSourceMode"
          ref="sourceRef"
          v-model="source"
          class="form-control font-monospace border-0 rounded-0 bootstrap-pro-tiptap-editor__source"
          :style="contentDynamicStyles"
          :readonly="disabled"
          :aria-label="t('editor.sourceCode.tooltip')"
          spellcheck="false"
          data-testid="source"
          @blur="applySource"
        />

        <slot
          name="editor"
          v-bind="{ editor, props: { 'class': 'bootstrap-pro-tiptap-editor__content', 'data-testid': 'value' } }"
        >
          <!-- Hidden, not removed, in source mode, so the editor view stays mounted -->
          <EditorContent
            v-show="!isSourceMode"
            class="bootstrap-pro-tiptap-editor__content"
            :class="contentDynamicClasses"
            :style="contentDynamicStyles"
            :editor="editor"
            data-testid="value"
          />
        </slot>

        <slot name="bottom" v-bind="{ editor }">
          <div v-if="hasExtension(editor, 'characterCount')" class="card-footer d-flex justify-content-end gap-3 small text-body-secondary text-uppercase bootstrap-pro-tiptap-editor__footer">
            <span>{{ editor.storage.characterCount.words() }} {{ t('editor.words') }}</span>
            <span>{{ editor.storage.characterCount.characters() }} {{ t('editor.characters') }}</span>
          </div>
        </slot>
      </div>

      <div v-if="hasError" class="invalid-feedback d-block">
        <div v-for="(message, i) in errorList" :key="i">
          {{ message }}
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style lang="scss">
@forward '@/styles/index';
</style>
