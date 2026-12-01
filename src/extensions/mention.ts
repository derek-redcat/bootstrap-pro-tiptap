import type { MentionOptions as TiptapMentionOptions } from '@tiptap/extension-mention'
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion'

import { Mention as TiptapMention } from '@tiptap/extension-mention'
import { VueRenderer } from '@tiptap/vue-3'

import MentionList from './components/mention/MentionList.vue'

/**
 * Represents the interface for mention options.
 *
 * Supply `suggestion.items` to look up matches for the typed query. Each item is the attributes of
 * the mention node it inserts: `id` identifies it and `label` is the text shown in the list and in
 * the document; an optional `description` is shown under the label in the list only.
 * `suggestion.minQueryLength` and `suggestion.debounce` keep a remote lookup from
 * running on every keystroke, and the `signal` passed to `items` aborts a superseded request.
 */
export interface MentionOptions extends TiptapMentionOptions {}

type MentionListInstance = InstanceType<typeof MentionList>

/**
 * Renders the suggestion popup: a Bootstrap list group anchored to the cursor.
 */
function renderSuggestion() {
  let component: VueRenderer | undefined
  let unmount: (() => void) | undefined

  return {
    onStart: (props: SuggestionProps) => {
      component = new VueRenderer(MentionList, { props, editor: props.editor })

      if (component.element)
        unmount = props.mount(component.element as HTMLElement)
    },
    onUpdate: (props: SuggestionProps) => {
      component?.updateProps(props)
    },
    onKeyDown: (props: SuggestionKeyDownProps) => {
      return (component?.ref as MentionListInstance | undefined)?.onKeyDown(props) ?? false
    },
    onExit: () => {
      unmount?.()
      component?.destroy()
      unmount = undefined
      component = undefined
    },
  }
}

export const Mention = /* @__PURE__ */ TiptapMention.extend<MentionOptions>({
  addOptions() {
    const parent = this.parent?.() as TiptapMentionOptions

    return {
      ...parent,
      suggestion: {
        ...parent.suggestion,
        render: renderSuggestion,
      },
    }
  },
})
