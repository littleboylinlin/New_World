import { t } from '../i18n'
import { generateHTML, generateJSON, getSchema } from '@tiptap/core'
import type { JSONContent } from '@tiptap/core'
import { Image } from '@tiptap/extension-image'
import { TableKit } from '@tiptap/extension-table'
import { StarterKit } from '@tiptap/starter-kit'
import { imageInfo } from './markup'
import type { DocumentContent } from './model'

const LocalImage = Image.extend({
  parseHTML() {
    return [{ tag: 'img[src]', getAttrs: (node) => imageInfo(node.getAttribute('src')) ? null : false }]
  },
  renderHTML({ HTMLAttributes }) {
    const { src, alt } = HTMLAttributes
    return ['img', imageInfo(src) ? { src, alt: alt ?? '' } : { alt: alt || t('schema.imageUnavailable') }]
  },
}).configure({ allowBase64: true })

export const documentExtensions = [StarterKit.configure({ link: false }), LocalImage, TableKit.configure({ table: { resizable: false } })]

export function fromMarkup(markup: string) {
  return generateJSON(markup, documentExtensions) as DocumentContent
}

export function toMarkup(content: DocumentContent) {
  return generateHTML(content, documentExtensions)
}

const schema = getSchema(documentExtensions)

export const documentNode = (content: DocumentContent) => schema.nodeFromJSON(content)

export function checkDocument(content: DocumentContent) {
  const node = documentNode(content)
  node.check()
  if (node.type !== schema.topNodeType) throw new Error(t('schema.theManuscriptTextStructureIsInvalid'))
}

/** A ProseMirror parser can ignore children of text nodes and text on
 * non-text nodes. An unavailable image also passes structural checks. */
export function checkBackupDocument(content: DocumentContent) {
  checkDocument(content)
  function visit(node: JSONContent) {
    if ((node.type === 'text' ? node.content !== undefined : node.text !== undefined)
      || (node.type === 'image' && !imageInfo(node.attrs?.src))) {
      throw new Error(t('schema.theManuscriptTextStructureIsInvalid'))
    }
    node.content?.forEach(visit)
  }
  visit(content)
}
