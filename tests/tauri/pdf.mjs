import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

async function readPdf(root, verify) {
  const bytes = new Uint8Array(await readFile(join(root, 'export-smoke.pdf')))
  const loading = getDocument({ data: bytes, useSystemFonts: true })
  try {
    await verify(await loading.promise)
  } finally {
    await loading.destroy()
  }
}

function expectA4(page) {
  const [x1, y1, x2, y2] = page.view
  expect(Math.abs(x2 - x1 - 595.28)).toBeLessThan(3)
  expect(Math.abs(y2 - y1 - 841.89)).toBeLessThan(3)
}

export async function verifyPdf(root) {
  await readPdf(root, async (document) => {
    expect(document.numPages).toBe(2)
    for (const [index, line] of ['New World first page', 'New World second page'].entries()) {
      const page = await document.getPage(index + 1)
      const text = await page.getTextContent()
      expect(text.items.map(({ str }) => str).join('')).toContain(line)
      expectA4(page)
    }
  })
}

export async function verifyCoverPdf(root) {
  await readPdf(root, async (document) => {
    expect(document.numPages).toBeGreaterThanOrEqual(2)
    const text = async (number) => {
      const page = await document.getPage(number)
      expectA4(page)
      return (await page.getTextContent()).items.map(({ str }) => str).join(' ')
    }
    const cover = await text(1)
    expect(cover.replace(/\s/g, '')).toContain('雾港')
    expect(cover).toContain('Desktop Author')
    expect(cover).toContain('Desktop subtitle')
    expect(cover).toContain('Second paragraph.')
    expect(cover).not.toContain('Desktop project manuscript.')
    expect(await text(2)).toContain('Desktop project manuscript.')
  })
}
