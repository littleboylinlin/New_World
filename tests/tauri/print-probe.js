export async function printProbe() {
  const css = document.createElement('style')
  css.textContent = `
    #native-pdf-probe { display: none; }
    @media print {
      @page { size: A4; margin: 20mm; }
      html, body { position: static; display: block; height: auto; min-height: 0; overflow: visible; margin: 0; padding: 0; }
      body > :not(#native-pdf-probe) { display: none !important; }
      #native-pdf-probe { display: block; }
      #native-pdf-probe p + p { break-before: page; page-break-before: always; }
    }
  `
  const page = document.createElement('main')
  page.id = 'native-pdf-probe'
  for (const line of ['New World first page', 'New World second page']) {
    const paragraph = document.createElement('p')
    paragraph.textContent = line
    page.append(paragraph)
  }
  document.head.append(css)
  document.body.append(page)
  try {
    await window.newWorldDesktop.savePdf('New World PDF', 20)
  } finally {
    css.remove()
    page.remove()
  }
}
