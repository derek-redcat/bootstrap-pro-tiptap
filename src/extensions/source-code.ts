import type { GeneralOptions } from '@/type'

import { Extension } from '@tiptap/core'

import { SourceCodeActionButton } from './components/ActionButton'

export interface SourceCodeOptions extends GeneralOptions<SourceCodeOptions> {}

/**
 * Adds a toolbar button that swaps the editor for a textarea of its HTML. The edited source is
 * parsed back into the editor when the textarea loses focus, when source mode is left, or when
 * the editor unmounts, so it is held to the same schema as anything pasted.
 */
export const SourceCode = /* @__PURE__ */ Extension.create<SourceCodeOptions>({
  name: 'sourceCode',
  addOptions() {
    return {
      ...this.parent?.(),
      button: ({ editor, t }) => ({
        component: SourceCodeActionButton,
        componentProps: {
          editor,
          t,
        },
      }),
    }
  },
})
