import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

export async function verifyPdf(root) {
  const bytes = new Uint8Array(await readFile(join(root, 'export-smoke.pdf')))
  const loading = getDocument({ data: bytes, useSystemFonts: true })
  try {
    const document = await loading.promise
    expect(document.numPages).toBe(2)
    for (const [index, line] of ['New World first page', 'New World second page'].entries()) {
      const page = await document.getPage(index + 1)
      const text = await page.getTextContent()
      expect(text.items.map(({ str }) => str).join('')).toContain(line)
      const [x1, y1, x2, y2] = page.view
      expect(Math.abs(x2 - x1 - 595.28)).toBeLessThan(3)
      expect(Math.abs(y2 - y1 - 841.89)).toBeLessThan(3)
    }
  } finally {
    await loading.destroy()
  }
}
