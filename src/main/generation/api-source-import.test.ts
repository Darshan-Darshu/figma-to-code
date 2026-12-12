import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { XMLParser, XMLBuilder } from 'fast-xml-parser'
import { importApiSource } from './api-source-import.ts'
import { apiContextText } from '../../shared/generation/api-source.ts'

it('imports workbook rows with provenance and applies reviewed endpoint mapping', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'api-import-'))
  try {
    const file = path.join(root, 'apis.xlsx')
    const archive = zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
      'xl/workbook.xml': strToU8('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Endpoints" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/worksheets/sheet1.xml': strToU8('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Method</t></is></c><c r="B1" t="inlineStr"><is><t>Path</t></is></c><c r="C1" t="inlineStr"><is><t>Code</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>GET</t></is></c><c r="B2" t="inlineStr"><is><t>/items</t></is></c><c r="C2" t="inlineStr"><is><t>001</t></is></c></row></sheetData></worksheet>')
    })
    await writeFile(file, archive)
    const source = await importApiSource(file)
    assert.deepEqual(source.sheets[0]?.rows[1], { number: 2, cells: ['GET', '/items', '001'] })
    const mappings = [{ sourceId: source.id, sheet: 'Endpoints', headerRow: 1, methodColumn: 0, pathColumn: 1, included: true }]
    assert.match(apiContextText({ sources: [source], mappings }), /Endpoint: GET \/items/)
    assert.match(apiContextText({ sources: [source], mappings }), /Columns: \["Method","Path","Code"\]/)
    assert.match(apiContextText({ sources: [source], mappings }), /001/)
    assert.throws(() => apiContextText({ sources: [source], mappings: [] }), /Review the mapping/)
    assert.throws(() => apiContextText({ sources: [source], mappings: [...mappings, mappings[0]!] }), /Duplicate mapping/)
    assert.throws(() => apiContextText({ sources: [source], mappings: [{ ...mappings[0]!, pathColumn: 999 }] }), /existing column/)
    assert.throws(() => apiContextText({ sources: [source, { ...source, id: 'other' }], mappings: [...mappings, { ...mappings[0]!, sourceId: 'other' }] }), /Duplicate endpoint/)
    const sparse = unzipSync(archive)
    const worksheet = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(strFromU8(sparse['xl/worksheets/sheet1.xml']!))
    for (const [index, row] of worksheet.worksheet.sheetData.row.entries()) {
      const rowNumber = index === 0 ? 4 : 7
      row['@_r'] = rowNumber
      row.c.forEach((cell: Record<string, unknown>, column: number) => { cell['@_r'] = `${String.fromCharCode(65 + column)}${rowNumber}` })
    }
    sparse['xl/worksheets/sheet1.xml'] = strToU8(new XMLBuilder({ ignoreAttributes: false }).build(worksheet))
    await writeFile(file, zipSync(sparse))
    const sparseSource = await importApiSource(file)
    assert.deepEqual(sparseSource.sheets[0]?.rows.map((row) => row.number), [4, 7])
    assert.deepEqual(sparseSource.sheets[0]?.rows[1]?.cells, ['GET', '/items', '001'])
    worksheet.worksheet.sheetData.row[1].c[0].f = '1+1'
    sparse['xl/worksheets/sheet1.xml'] = strToU8(new XMLBuilder({ ignoreAttributes: false }).build(worksheet))
    await writeFile(file, zipSync(sparse))
    await assert.rejects(importApiSource(file), /no cached result/)
    worksheet.worksheet.sheetData.row[1]['@_r'] = 20_001
    sparse['xl/worksheets/sheet1.xml'] = strToU8(new XMLBuilder({ ignoreAttributes: false }).build(worksheet))
    await writeFile(file, zipSync(sparse))
    await assert.rejects(importApiSource(file), /row\/column limit/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('rejects legacy files without parsing', async () => {
  await assert.rejects(importApiSource('context.xls'), /Convert legacy/)
  await assert.rejects(importApiSource('context.doc'), /Convert legacy/)
})

it('extracts Word paragraphs and table text with document references', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'api-word-'))
  try {
    const file = path.join(root, 'requirements.docx')
    await writeFile(file, zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>GET /items is public.</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Response</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>array of items</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
    }))
    const source = await importApiSource(file)
    assert.equal(source.kind, 'word')
    assert.equal(source.sections[0]?.reference, 'Paragraph 1')
    assert.match(apiContextText({ sources: [source], mappings: [] }), /GET \/items is public/)
    assert.match(apiContextText({ sources: [source], mappings: [] }), /array of items/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

function pdfFixture(text: string): Buffer {
  const content = text ? `BT /F1 12 Tf 30 750 Td (${text}) Tj ET` : ''
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`
  ]
  let document = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(document)
    document += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = Buffer.byteLength(document)
  document += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(document)
}

it('extracts PDF page text and rejects pages requiring OCR, corrupt files and cancellation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'api-pdf-'))
  try {
    const file = path.join(root, 'requirements.pdf')
    await writeFile(file, pdfFixture('GET /items returns an array'))
    const source = await importApiSource(file)
    assert.equal(source.kind, 'pdf')
    assert.equal(source.sections[0]?.reference, 'Page 1')
    assert.match(source.sections[0]?.text ?? '', /GET \/items returns an array/)
    await assert.rejects(importApiSource(file, { signal: AbortSignal.abort() }), /cancelled/)
    await assert.rejects(importApiSource(file, { timeoutMs: 1 }), /timed out/)
    await writeFile(file, pdfFixture(''))
    await assert.rejects(importApiSource(file), /OCR is required/)
    await writeFile(file, 'not a PDF')
    await assert.rejects(importApiSource(file), /PDF|pdf/i)
  } finally { await rm(root, { recursive: true, force: true }) }
})