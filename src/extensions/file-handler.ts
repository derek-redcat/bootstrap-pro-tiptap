import type { Editor } from '@tiptap/core'
import type { FileHandlerOptions as TiptapFileHandlerOptions } from '@tiptap/extension-file-handler'
import type { ImageOptions } from './image'

import { FileHandler as TiptapFileHandler } from '@tiptap/extension-file-handler'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import Logger from '@/utils/logger'

/**
 * Represents the interface for file handler options.
 *
 * `onDrop` and `onPaste` default to uploading each file through the `upload` option of the
 * `Image` extension and inserting the returned URL, so drag-and-drop and paste behave exactly
 * like the image dialog's upload tab. Supply your own callbacks to handle other file types.
 *
 * Images embedded in pasted HTML as `data:` URLs (as Google Docs does) are uploaded the same way:
 * each shows from a temporary `blob:` URL until its upload resolves, then takes the uploaded URL.
 * One whose upload fails is removed, so base64 image data never reaches the saved content.
 */
export interface FileHandlerOptions extends TiptapFileHandlerOptions {}

/**
 * The image MIME types handled when `allowedMimeTypes` is not configured.
 */
const DEFAULT_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/**
 * Returns the `Image` extension's `upload` option, warning when there is none to upload with.
 */
function getUpload(editor: Editor): ImageOptions['upload'] {
  const imageExtension = editor.extensionManager.extensions.find(extension => extension.name === 'image')
  const upload = (imageExtension?.options as ImageOptions | undefined)?.upload

  if (!upload)
    Logger.warn('FileHandler needs the Image extension configured with an `upload` function to insert dropped or pasted images.')

  return upload
}

/**
 * Uploads files through the `Image` extension's `upload` option, resolving with the URLs in the
 * order the files were given. A file whose upload fails is logged and left out.
 */
async function uploadImages(editor: Editor, files: File[]): Promise<string[]> {
  const upload = getUpload(editor)

  if (!upload)
    return []

  const results = await Promise.allSettled(files.map(file => upload(file)))

  return results.flatMap((result) => {
    if (result.status === 'rejected') {
      Logger.error(`Failed to execute upload file: ${result.reason}`)
      return []
    }

    return result.value ? [result.value] : []
  })
}

/**
 * Inserts an image node for each URL at the given position.
 */
function insertImages(editor: Editor, srcs: string[], position: number) {
  if (!srcs.length || editor.isDestroyed)
    return

  // The document may have changed while the upload ran, so keep the position inside it.
  const safePosition = Math.min(position, editor.state.doc.content.size)

  editor
    .chain()
    .insertContentAt(safePosition, srcs.map(src => ({ type: 'image', attrs: { src } })))
    .focus()
    .run()
}

/**
 * Decodes a `data:` URL into a File, or returns null when it is malformed.
 */
function dataUrlToFile(src: string): File | null {
  const comma = src.indexOf(',')
  if (comma === -1)
    return null

  const header = src.slice('data:'.length, comma)
  const data = src.slice(comma + 1)
  const type = header.split(';')[0] || 'text/plain'

  try {
    const bytes = header.endsWith(';base64')
      ? Uint8Array.from(atob(data), char => char.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(data))

    return new File([bytes], `pasted-image.${type.split('/')[1] ?? 'bin'}`, { type })
  }
  catch {
    return null
  }
}

/**
 * Points every image whose source is `from` at `to`, or removes those images when `to` is null.
 * Kept out of the undo history, so undoing the paste removes the image rather than restoring
 * its temporary source.
 */
function replaceImageSrc(editor: Editor, from: string, to: string | null) {
  if (editor.isDestroyed)
    return

  const { state } = editor
  const matches: { pos: number, node: typeof state.doc }[] = []

  state.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && node.attrs.src === from)
      matches.push({ pos, node })
  })

  if (!matches.length)
    return

  const tr = state.tr
  // Work from the end of the document so earlier positions stay valid as nodes are removed.
  for (const { pos, node } of matches.reverse()) {
    if (to)
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: to })
    else
      tr.delete(pos, pos + node.nodeSize)
  }

  editor.view.dispatch(tr.setMeta('addToHistory', false))
}

/**
 * Swaps each allowed `data:` image in pasted HTML for a `blob:` URL the editor can show while the
 * image uploads, then starts that upload. Returns the HTML unchanged when it has no such image.
 */
function uploadPastedDataImages(editor: Editor, html: string, allowedMimeTypes: string[] | undefined): string {
  if (!html.includes('data:'))
    return html

  const doc = new DOMParser().parseFromString(html, 'text/html')
  const images = Array.from(doc.querySelectorAll<HTMLImageElement>('img[src^="data:"]'))
  const pending = images.flatMap((img) => {
    const file = dataUrlToFile(img.getAttribute('src') ?? '')
    if (!file || (allowedMimeTypes && !allowedMimeTypes.includes(file.type)))
      return []

    const blobUrl = URL.createObjectURL(file)
    img.setAttribute('src', blobUrl)
    return [{ file, blobUrl }]
  })

  if (!pending.length)
    return html

  const upload = getUpload(editor)

  for (const { file, blobUrl } of pending) {
    Promise.resolve(upload?.(file))
      .then((url) => {
        if (!url)
          throw new Error('No link received after upload')

        replaceImageSrc(editor, blobUrl, url)
      })
      .catch((error) => {
        Logger.error(`Failed to execute upload file: ${error}`)
        replaceImageSrc(editor, blobUrl, null)
      })
      .finally(() => URL.revokeObjectURL(blobUrl))
  }

  return doc.body.innerHTML
}

export const FileHandler = /* @__PURE__ */ TiptapFileHandler.extend<FileHandlerOptions>({
  addOptions() {
    return {
      ...this.parent?.() as TiptapFileHandlerOptions,
      allowedMimeTypes: DEFAULT_IMAGE_MIME_TYPES,
      onDrop: async (editor, files, pos) => {
        insertImages(editor, await uploadImages(editor, files), pos)
      },
      onPaste: async (editor, files, htmlContent) => {
        // Clipboard HTML (e.g. an image copied from a web page) already carries its own markup,
        // which the editor's paste handling inserts; uploading the files too would duplicate it.
        if (htmlContent)
          return

        // Read the position before awaiting the upload: the selection may move while it runs.
        const position = editor.state.selection.anchor
        insertImages(editor, await uploadImages(editor, files), position)
      },
    }
  },

  addProseMirrorPlugins() {
    const { editor } = this

    return [
      ...(this.parent?.() || []),
      new Plugin({
        key: new PluginKey('fileHandlerPastedImages'),
        props: {
          transformPastedHTML: html => uploadPastedDataImages(editor, html, this.options.allowedMimeTypes),
        },
      }),
    ]
  },
})
