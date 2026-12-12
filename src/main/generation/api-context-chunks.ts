import { createHash, randomUUID } from 'node:crypto'
import { readFile, mkdir, rename, rm, lstat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { apiContextEntries, type ApiContextInput } from '../../shared/generation/api-source.js'
import { planDocumentPath } from '../../shared/generation/publish.js'

export interface ApiEvidenceUnit {
  id: string
  sourceId: string
  reference: string
  start: number
  end: number
}

export interface ApiContextPart {
  id: string
  file: string
  start: number
  end: number
  hash: string
  content: string
  units: ApiEvidenceUnit[]
}

export interface ApiContextBundle {
  schemaVersion: 1
  fingerprint: string
  hash: string
  length: number
  parts: ApiContextPart[]
}

export const API_CONTEXT_PART_LIMIT = 16_000
export const API_CONTEXT_MAX_PART_UNITS = 12
export const contextHash = (text: string): string => createHash('sha256').update(text).digest('hex')

export function buildApiContextBundle(input: ApiContextInput, answers: unknown = [], limit = API_CONTEXT_PART_LIMIT): ApiContextBundle {
  if (!Number.isInteger(limit) || limit < 1024) throw new Error('The context part budget is too small.')
  const entries = apiContextEntries(input)
  const parts: ApiContextPart[] = []
  let position = 0
  for (const [index, entry] of entries.entries()) {
    const text = `${index ? '\n\n' : ''}${entry.text}`
    let offset = 0
    while (offset < text.length) {
      const id = `part-${String(parts.length + 1).padStart(3, '0')}`
      let size = Math.min(text.length - offset, limit - 512)
      let part: ApiContextPart
      while (true) {
        if (/^[\uDC00-\uDFFF]$/.test(text[offset + size] ?? '') && /^[\uD800-\uDBFF]$/.test(text[offset + size - 1] ?? '')) size--
        const start = position + offset
        part = { id, file: `api-context/${id}.md`, start, end: start + size, hash: '', content: text.slice(offset, offset + size), units: [{ id: `unit-${index + 1}`, sourceId: entry.sourceId, reference: entry.reference, start, end: start + size }] }
        part.hash = contextHash(part.content)
        const serializedLength = JSON.stringify(part).length
        if (serializedLength <= limit) break
        size = Math.max(0, Math.min(size - 1, Math.floor(size * limit / serializedLength) - 16))
        if (size === 0) break
      }
      if (size <= 0) throw new Error('Context provenance exceeds the part budget.')
      const previous = parts.at(-1)
      const units = previous ? previous.units.map((unit) => ({ ...unit })) : []
      for (const unit of part.units) {
        const last = units.at(-1)
        if (last?.id === unit.id && last.end === unit.start) last.end = unit.end
        else units.push(unit)
      }
      const merged = previous && { ...previous, end: part.end, content: previous.content + part.content, hash: contextHash(previous.content + part.content), units }
      if (merged && merged.units.length <= API_CONTEXT_MAX_PART_UNITS && JSON.stringify(merged).length <= limit) parts[parts.length - 1] = merged
      else parts.push(part)
      offset += size
    }
    position += text.length
  }
  const content = parts.map((part) => part.content).join('')
  return { schemaVersion: 1, fingerprint: contextHash(JSON.stringify({ input, answers, splitterVersion: 2, limit, maxPartUnits: API_CONTEXT_MAX_PART_UNITS })), hash: contextHash(content), length: content.length, parts }
}

export function contextPartMarkdown(part: ApiContextPart): string {
  return `# API context ${part.id}\n\nSource range: ${part.start}:${part.end}; SHA-256: ${part.hash}\n\n${part.units.map((unit) => `- ${unit.id}: [document:${unit.sourceId}] ${unit.reference} (${unit.start}:${unit.end})`).join('\n')}\n\n${part.content}`
}

export function contextIndexMarkdown(bundle: ApiContextBundle): string {
  return `# API Context Index\n\nSource SHA-256: ${bundle.hash}\n\n${bundle.parts.map((part) => `- [${part.id}](${part.file.replace('api-context/', '')}): ${part.start}:${part.end}`).join('\n')}\n`
}

export async function verifyApiContextBundle(target: string, bundle: ApiContextBundle): Promise<void> {
  for (const part of bundle.parts) {
    const contents = await readFile(await planDocumentPath(target, part.file), 'utf8')
    if (contents !== contextPartMarkdown(part)) throw new Error(`API context ${part.id} changed. Restore source artifacts before publishing or generating.`)
  }
  if (await readFile(await planDocumentPath(target, 'api-context/INDEX.md'), 'utf8') !== contextIndexMarkdown(bundle)) throw new Error('The API context index changed.')
}

export async function writeApiContextBundle(target: string, blueprint: string, bundle: ApiContextBundle): Promise<void> {
  const directory = path.join(blueprint, 'planning', 'api-context')
  await mkdir(directory, { recursive: true })
  const ownershipFile = path.join(directory, 'owned.json')
  let owned: Record<string, string[]> = {}
  try { owned = JSON.parse(await readFile(ownershipFile, 'utf8')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  if (!owned || typeof owned !== 'object' || Array.isArray(owned) || Object.entries(owned).some(([name, hashes]) => !/^api-context\/(?:INDEX|part-\d+)\.md$/.test(name) || !Array.isArray(hashes) || hashes.some((hash) => !/^[a-f0-9]{64}$/.test(hash)))) throw new Error('Invalid API context ownership record.')
  const documents = new Map(bundle.parts.map((part) => [part.file, contextPartMarkdown(part)]))
  documents.set('api-context/INDEX.md', contextIndexMarkdown(bundle))
  const paths = new Map<string, string>()
  for (const name of new Set([...Object.keys(owned), ...documents.keys()])) {
    const file = await planDocumentPath(target, name)
    try {
      const contents = await readFile(file, 'utf8')
      if (!owned[name]?.includes(contextHash(contents))) throw new Error(`API context document ${name} is unowned or was edited. Preserve it before retrying.`)
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    paths.set(name, file)
  }
  const reserved = { ...owned }
  for (const [name, contents] of documents) reserved[name] = [...new Set([...(owned[name] ?? []), contextHash(contents)])]
  const atomicWrite = async (file: string, contents: string) => {
    await mkdir(path.dirname(file), { recursive: true })
    const temporary = `${file}.${randomUUID()}.tmp`
    try { await writeFile(temporary, contents, { flag: 'wx' }); await rename(temporary, file) } finally { await rm(temporary, { force: true }) }
  }
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('API context metadata cannot be a symbolic link.')
  await atomicWrite(ownershipFile, JSON.stringify(reserved))
  for (const [name, contents] of documents) await atomicWrite(paths.get(name)!, contents)
  for (const name of Object.keys(owned)) if (!documents.has(name)) await rm(paths.get(name)!, { force: true })
  await atomicWrite(path.join(directory, 'manifest.json'), JSON.stringify(bundle))
  await atomicWrite(ownershipFile, JSON.stringify(Object.fromEntries([...documents].map(([name, contents]) => [name, [contextHash(contents)]]))))
}