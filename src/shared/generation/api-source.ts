export interface ApiSourceSection {
  reference: string
  text: string
}

export interface ApiWorkbookSheet {
  name: string
  rows: { number: number; cells: string[] }[]
}

export interface ApiSource {
  id: string
  name: string
  hash: string
  kind: 'excel' | 'word' | 'pdf'
  sections: ApiSourceSection[]
  sheets: ApiWorkbookSheet[]
}

export interface ApiSheetMapping {
  sourceId: string
  sheet: string
  headerRow: number
  methodColumn: number | null
  pathColumn: number | null
  included: boolean
}

export interface ApiContextInput {
  schemaVersion: 1
  kind: 'api'
  target: string
  sources: ApiSource[]
  mappings: ApiSheetMapping[]
  reviewed: boolean
  framework: string | null
}

export interface ApiContextEntry {
  sourceId: string
  reference: string
  text: string
}

export function apiContextEntries(input: Pick<ApiContextInput, 'sources' | 'mappings'>): ApiContextEntry[] {
  const entries: ApiContextEntry[] = []
  const endpoints = new Set<string>()
  const mappingKeys = new Set<string>()
  for (const mapping of input.mappings) {
    const key = JSON.stringify([mapping.sourceId, mapping.sheet])
    if (mappingKeys.has(key)) throw new Error(`Duplicate mapping for ${mapping.sheet}.`)
    mappingKeys.add(key)
    if (!input.sources.some((source) => source.id === mapping.sourceId && source.sheets.some((sheet) => sheet.name === mapping.sheet))) throw new Error(`Unknown source/sheet mapping: ${mapping.sheet}.`)
  }
  for (const source of input.sources) {
    const append = (text: string, reference: string) => entries.push({ sourceId: source.id, reference, text })
    append(`# ${source.name} [document:${source.id}]`, 'Document')
    for (const section of source.sections) append(`## ${section.reference}\n${section.text}`, section.reference)
    for (const sheet of source.sheets) {
      const mapping = input.mappings.find((item) => item.sourceId === source.id && item.sheet === sheet.name)
      if (!mapping) throw new Error(`Review the mapping for ${source.name}: ${sheet.name}.`)
      if (!mapping.included) continue
      const header = sheet.rows.find((row) => row.number === mapping.headerRow)
      if (!header) throw new Error(`Choose an existing header row for ${sheet.name}.`)
      if ((mapping.methodColumn === null) !== (mapping.pathColumn === null)) throw new Error(`Map both method and path, or treat ${sheet.name} as requirements.`)
      for (const column of [mapping.methodColumn, mapping.pathColumn]) if (column !== null && (!Number.isInteger(column) || column < 0 || column >= header.cells.length)) throw new Error(`Choose an existing column for ${sheet.name}.`)
      if (mapping.methodColumn !== null && mapping.methodColumn === mapping.pathColumn) throw new Error(`Method and path need different columns for ${sheet.name}.`)
      append(`## Sheet ${sheet.name}; header row ${mapping.headerRow}`, `Sheet ${sheet.name}`)
      for (const row of sheet.rows.filter((row) => row.number < mapping.headerRow)) append(`Row ${row.number}: ${JSON.stringify(row.cells)}`, `${sheet.name}, row ${row.number}`)
      append(`Columns: ${JSON.stringify(header.cells)}`, `${sheet.name}, header row ${mapping.headerRow}`)
      for (const row of sheet.rows) {
        if (row.number <= mapping.headerRow) continue
        let endpoint = ''
        if (mapping.methodColumn !== null && mapping.pathColumn !== null) {
          const method = (row.cells[mapping.methodColumn] ?? '').trim().toUpperCase()
          const apiPath = (row.cells[mapping.pathColumn] ?? '').trim()
          if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) || !/^\/[^\s]*$/.test(apiPath)) throw new Error(`Invalid HTTP method/path at ${source.name}, ${sheet.name}, row ${row.number}.`)
          const key = `${method} ${apiPath}`
          if (endpoints.has(key)) throw new Error(`Duplicate endpoint ${key}; resolve the duplicate before planning.`)
          endpoints.add(key)
          endpoint = `Endpoint: ${key}\n\n`
        }
        append(`${endpoint}Row ${row.number}: ${JSON.stringify(row.cells)}`, `${sheet.name}, row ${row.number}`)
      }
    }
  }
  const result = entries.map((entry) => entry.text).join('\n\n')
  if (!input.sources.length || !input.sources.some((source) => source.sections.some((section) => section.text.trim()) || source.sheets.some((sheet) => input.mappings.some((mapping) => mapping.sourceId === source.id && mapping.sheet === sheet.name && mapping.included)))) throw new Error('Select at least one nonempty context source.')
  if (result.length > 2_000_000) throw new Error('The reviewed API context exceeds the 2 MB text limit.')
  return entries
}

export function apiContextText(input: Pick<ApiContextInput, 'sources' | 'mappings'>): string {
  return apiContextEntries(input).map((entry) => entry.text).join('\n\n')
}