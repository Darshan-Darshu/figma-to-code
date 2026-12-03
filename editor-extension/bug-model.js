const path = require('node:path')

const MAX_DOCUMENTS = 10
const MAX_BYTES = 100 * 1024
const TEXT_EXTENSIONS = new Set(['.md', '.txt', '.markdown'])
const LIMIT_DOCUMENTS = 'You can add up to 10 documents.'
const LIMIT_BYTES = 'A document can be at most 100 KB.'
const BAD_TYPE = 'That file is not a markdown or text document.'

function emptyBugs() {
  return { epic: '', documents: [], error: '' }
}

function pastedName(documents) {
  const names = new Set(documents.map((item) => item.name))
  if (!names.has('Pasted note')) return 'Pasted note'
  let count = 2
  while (names.has(`Pasted note ${count}`)) count += 1
  return `Pasted note ${count}`
}

function addBugDocument(state, doc) {
  const documents = state.documents || []
  if (documents.length >= MAX_DOCUMENTS) return { ...state, error: LIMIT_DOCUMENTS }
  const text = String(doc.text ?? '')
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) return { ...state, error: LIMIT_BYTES }
  const name = String(doc.name || '').trim() || pastedName(documents)
  const id = doc.id || `doc-${documents.length + 1}`
  return { ...state, error: '', documents: [...documents, { id, name, text }] }
}

function acceptPaste(state, text) {
  if (!String(text || '').trim()) return state
  return addBugDocument(state, { name: pastedName(state.documents || []), text: String(text) })
}

function acceptFile(state, file, text) {
  if (!TEXT_EXTENSIONS.has(path.extname(file).toLowerCase())) return { ...state, error: BAD_TYPE }
  return addBugDocument(state, { name: path.basename(file), text })
}

function removeBugDocument(state, id) {
  return { ...state, error: '', documents: (state.documents || []).filter((item) => item.id !== id) }
}

function setEpic(state, value) {
  return { ...state, epic: String(value ?? '').trim() }
}

function normalizeBugs(value) {
  const epic = typeof value?.epic === 'string' ? value.epic : ''
  const documents = []
  if (Array.isArray(value?.documents)) {
    for (const item of value.documents) {
      if (!item || typeof item.name !== 'string' || typeof item.text !== 'string') continue
      if (Buffer.byteLength(item.text, 'utf8') > MAX_BYTES) continue
      documents.push({ id: typeof item.id === 'string' && item.id ? item.id : `doc-${documents.length + 1}`, name: item.name, text: item.text })
      if (documents.length >= MAX_DOCUMENTS) break
    }
  }
  return { epic, documents, error: '' }
}

module.exports = {
  BAD_TYPE,
  LIMIT_BYTES,
  LIMIT_DOCUMENTS,
  MAX_BYTES,
  MAX_DOCUMENTS,
  acceptFile,
  acceptPaste,
  addBugDocument,
  emptyBugs,
  normalizeBugs,
  pastedName,
  removeBugDocument,
  setEpic
}
