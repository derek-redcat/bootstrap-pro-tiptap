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
 *
 * Microsoft Word pastes its images as `file://` paths to temporary files the page cannot read,
 * but puts the same pictures on the clipboard as RTF. Those are matched to the `file://` images
 * in order and uploaded the same way; a `file://` image that cannot be matched is dropped.
 */
export interface FileHandlerOptions extends TiptapFileHandlerOptions {}

export interface FileHandlerStorage {
  /** `blob:` URLs of pasted images still uploading. */
  pendingUploads: Set<string>
}

declare module '@tiptap/core' {
  interface Storage {
    fileHandler: FileHandlerStorage
  }
}

/**
 * The editor's HTML without the images still uploading, so a save made before an upload resolves
 * never stores a `blob:` URL, which would be broken for every other reader. The image arrives in
 * the next update, once its upload resolves.
 */
export function withoutPendingUploads(editor: Editor, html: string): string {
  const pending = editor.storage.fileHandler?.pendingUploads
  if (!pending?.size)
    return html

  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    if (pending.has(img.getAttribute('src') ?? ''))
      img.remove()
  }

  return doc.body.innerHTML
}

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
 * Opens an RTF picture group up to its image data: `{\pict`, its properties, `\bliptag`, and the
 * optional `\blipuid` group that precedes the hex bytes.
 */
const RTF_PICTURE_HEADER = /\{\\pict[\s\S]+?\\bliptag-?\d+(?:\\blipupi-?\d+)?(?:\{\\\*\\blipuid\s?[\da-f]+)?[\s}]*?/i

/**
 * A whole RTF picture group: the header above, then the image's hex bytes.
 */
const RTF_PICTURE = new RegExp(`(?:${RTF_PICTURE_HEADER.source})[\\da-f\\s]+\\}`, 'gi')

/**
 * The PNG and JPEG pictures in a clipboard's RTF, as files, in document order. Word stores each
 * image again as a Windows metafile for older readers; those copies are skipped.
 */
function rtfImageFiles(rtf: string): File[] {
  return (rtf.match(RTF_PICTURE) ?? []).flatMap((picture) => {
    const type = picture.includes('\\pngblip')
      ? 'image/png'
      : picture.includes('\\jpegblip') ? 'image/jpeg' : null
    if (!type)
      return []

    const hex = picture.replace(RTF_PICTURE_HEADER, '').replace(/[^\da-f]/gi, '')
    const bytes = new Uint8Array(hex.length / 2)
    for (let i = 0; i < bytes.length; i++)
      bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)

    return [new File([bytes], `pasted-image.${type.split('/')[1]}`, { type })]
  })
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
 * Swaps each image in pasted HTML whose bytes are on the clipboard but not at a loadable URL for a
 * `blob:` URL the editor can show while the image uploads, then starts that upload:
 *
 * - `data:` images (e.g. from Google Docs), decoded from the URL itself;
 * - `file://` images (from Microsoft Word), taken in order from the clipboard's RTF.
 *
 * A `file://` image that cannot be matched to an RTF picture is removed: it would never load.
 * Returns the HTML unchanged when it has no such image.
 */
function uploadPastedImages(editor: Editor, html: string, rtf: string, allowedMimeTypes: string[] | undefined): string {
  if (!html.includes('data:') && !html.includes('file:'))
    return html

  const doc = new DOMParser().parseFromString(html, 'text/html')
  const pending: { file: File, blobUrl: string }[] = []
  const isAllowed = (file: File) => !allowedMimeTypes || allowedMimeTypes.includes(file.type)
  const stage = (img: HTMLImageElement, file: File) => {
    const blobUrl = URL.createObjectURL(file)
    img.setAttribute('src', blobUrl)
    pending.push({ file, blobUrl })
  }

  for (const img of Array.from(doc.querySelectorAll<HTMLImageElement>('img[src^="data:"]'))) {
    const file = dataUrlToFile(img.getAttribute('src') ?? '')
    if (file && isAllowed(file))
      stage(img, file)
  }

  const localImages = Array.from(doc.querySelectorAll<HTMLImageElement>('img[src^="file:"]'))
  if (localImages.length) {
    const rtfFiles = rtfImageFiles(rtf)
    // Pair images with RTF pictures only when the counts agree; otherwise the order cannot be trusted.
    const matched = rtfFiles.length === localImages.length

    if (!matched)
      Logger.warn(`Dropped ${localImages.length} pasted image(s) with a local file path: the clipboard held ${rtfFiles.length} matching picture(s).`)

    localImages.forEach((img, index) => {
      const file = matched ? rtfFiles[index] : null
      if (file && isAllowed(file))
        stage(img, file)
      else
        img.remove()
    })
  }

  if (!pending.length && !localImages.length)
    return html

  const upload = getUpload(editor)
  const { pendingUploads } = editor.storage.fileHandler

  for (const { file, blobUrl } of pending) {
    pendingUploads.add(blobUrl)
    Promise.resolve(upload?.(file))
      .then((url) => {
        if (!url)
          throw new Error('No link received after upload')

        // Settled before the swap, whose update must include the image.
        pendingUploads.delete(blobUrl)
        replaceImageSrc(editor, blobUrl, url)
      })
      .catch((error) => {
        Logger.error(`Failed to execute upload file: ${error}`)
        pendingUploads.delete(blobUrl)
        replaceImageSrc(editor, blobUrl, null)
      })
      .finally(() => URL.revokeObjectURL(blobUrl))
  }

  return doc.body.innerHTML
}

export const FileHandler = /* @__PURE__ */ TiptapFileHandler.extend<FileHandlerOptions, FileHandlerStorage>({
  addStorage() {
    return { pendingUploads: new Set<string>() }
  },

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
    // The RTF of the paste being handled. ProseMirror runs the paste event handler, then parses the
    // pasted HTML (calling transformPastedHTML) synchronously within the same event.
    let pastedRtf = ''

    return [
      ...(this.parent?.() || []),
      new Plugin({
        key: new PluginKey('fileHandlerPastedImages'),
        props: {
          handleDOMEvents: {
            paste: (_view, event) => {
              pastedRtf = event.clipboardData?.getData('text/rtf') ?? ''
              return false
            },
          },
          transformPastedHTML: (html) => {
            const rtf = pastedRtf
            pastedRtf = ''
            return uploadPastedImages(editor, html, rtf, this.options.allowedMimeTypes)
          },
        },
      }),
    ]
  },
})
