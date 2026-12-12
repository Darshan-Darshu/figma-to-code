import { parentPort, workerData } from 'node:worker_threads'
import readXlsxFile from 'read-excel-file/node'
import { unzipSync, strFromU8 } from 'fflate'
import { XMLParser } from 'fast-xml-parser'
import mammoth from 'mammoth'
import type { ApiSourceSection, ApiWorkbookSheet } from '../../shared/generation/api-source.js'

async function extract(): Promise<void> {
  const data = Buffer.from(workerData.bytes as Uint8Array)
  const sections: ApiSourceSection[] = []
  const sheets: ApiWorkbookSheet[] = []
  if (workerData.extension !== '.pdf') {
    let expanded = 0
    const archive = unzipSync(data, { filter: (entry) => {
      expanded += entry.originalSize
      if (expanded > 40_000_000 || entry.originalSize > 20_000_000) throw new Error('The expanded document exceeds the archive size limit.')
      return workerData.extension === '.xlsx' && /^xl\/worksheets\/[^/]+\.xml$/.test(entry.name)
    } })
    if (workerData.extension === '.xlsx') {
      const parser = new XMLParser({ ignoreAttributes: false, processEntities: false })
      for (const bytes of Object.values(archive)) {
        const document = parser.parse(strFromU8(bytes))
        const rows = document.worksheet?.sheetData?.row
        for (const row of Array.isArray(rows) ? rows : rows ? [rows] : []) {
          if (Number(row['@_r']) > 20_000) throw new Error('The workbook exceeds the row/column limit.')
          for (const cell of Array.isArray(row.c) ? row.c : row.c ? [row.c] : []) {
            const address = /^([A-Z]+)([1-9]\d*)$/i.exec(String(cell['@_r'] ?? ''))
            if (address && (Number(address[2]) > 20_000 || [...address[1]!.toUpperCase()].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0) > 200)) throw new Error('The workbook exceeds the row/column limit.')
            if (cell.f !== undefined && cell.v === undefined) throw new Error(`Formula at ${cell['@_r']} has no cached result. Recalculate and save the workbook.`)
          }
        }
      }
    }
  }
  if (workerData.extension === '.xlsx') {
    const workbook = await readXlsxFile(data, { trim: false, parseNumber: (value) => value })
    if (workbook.length > 50) throw new Error('The workbook exceeds 50 sheets.')
    let rowCount = 0
    for (const worksheet of workbook) {
      const rows: ApiWorkbookSheet['rows'] = []
      worksheet.data.forEach((row, index) => {
        if (++rowCount > 20_000 || row.length > 200) throw new Error('The workbook exceeds the row/column limit.')
        const cells = row.map((value) => value instanceof Date ? value.toISOString() : String(value ?? ''))
        if (cells.some((cell) => cell.trim())) rows.push({ number: index + 1, cells })
      })
      if (rows.length) sheets.push({ name: worksheet.sheet, rows })
    }
  } else if (workerData.extension === '.docx') {
    const document = await mammoth.extractRawText({ buffer: data })
    if (document.messages.some((message) => message.type === 'error')) throw new Error('Word extraction failed. Convert the document to a readable DOCX.')
    document.value.split(/\n\s*\n/).filter((text) => text.trim()).forEach((text, index) => sections.push({ reference: `Paragraph ${index + 1}`, text }))
  } else {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const loading = getDocument({ data: new Uint8Array(data), isEvalSupported: false, useSystemFonts: false })
    const document = await loading.promise
    try {
      if (document.numPages > 500) throw new Error('The PDF exceeds 500 pages.')
      for (let pageIndex = 1; pageIndex <= document.numPages; pageIndex++) {
        const page = await document.getPage(pageIndex)
        const content = await page.getTextContent()
        const text = content.items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim()
        if (!text) throw new Error(`PDF page ${pageIndex} has no extractable text. OCR is required before import.`)
        sections.push({ reference: `Page ${pageIndex}`, text })
      }
    } finally { await document.destroy() }
  }
  if (!sections.length && !sheets.length) throw new Error('This document contains no readable context.')
  const result = { sections, sheets }
  if (JSON.stringify(result).length > 2_000_000) throw new Error('The extracted document exceeds the 2 MB text limit.')
  parentPort?.postMessage({ ok: true, ...result })
}

void extract().catch((error: unknown) => parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : 'Document extraction failed.' }))