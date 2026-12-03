import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import { PageDiscovery } from './page-discovery.ts'
import { rememberProject, listRecents } from './recents.ts'
import { buildDesignFile } from './model.ts'

const input = { url: 'https://www.figma.com/design/FileKey/Demo', token: 'fixture' }
const metadata = { name: 'Demo', version: '42', document: { id: 'doc', type: 'DOCUMENT', name: 'Document', children: [
  { id: 'A', name: 'Same name', type: 'CANVAS' }, { id: 'B', name: 'Same name', type: 'CANVAS' }
] } }

it('lists only shallow metadata without importing or saving, and binds confirmation to owner and snapshot', async () => {
  const cacheDir = await mkdtemp(path.join(tmpdir(), 'figma-discovery-'))
  const requests: URL[] = []
  const discovery = new PageDiscovery(cacheDir, async (url) => {
    requests.push(new URL(String(url)))
    return Response.json(metadata)
  })
  try {
    const listed = await discovery.list(1, input)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].searchParams.get('depth'), '1')
    assert.ok(!requests[0].pathname.endsWith('/nodes'))
    assert.deepEqual(listed.pages.map((page) => page.id), ['A', 'B'])
    assert.deepEqual(await listRecents(cacheDir), [])
    const selection = { ...input, sessionId: listed.sessionId, selectedPageIds: ['B', 'B'] }
    assert.throws(() => discovery.take(2, selection), /expired or changed/)
    assert.throws(() => discovery.take(1, { ...selection, token: 'changed' }), /expired or changed/)
    assert.throws(() => discovery.take(1, { ...selection, selectedPageIds: [] }), /Select at least one/)
    assert.throws(() => discovery.take(1, { ...selection, selectedPageIds: ['missing'] }), /Select at least one/)
    const scope = discovery.take(1, selection)
    assert.equal(scope.metadata.version, '42')
    assert.deepEqual(scope.selectedPageIds, ['B'])
    assert.throws(() => discovery.take(1, selection), /expired or changed/)
    const cached = buildDesignFile({ ...metadata, document: { ...metadata.document, children: [metadata.document.children[0]] } }, 'FileKey')
    await rememberProject(cacheDir, cached, input.url)
    const again = await discovery.list(1, input)
    assert.deepEqual(again.importedPageIds, ['A'])
    discovery.cancel(1)
    assert.throws(() => discovery.take(1, { ...selection, sessionId: again.sessionId }), /expired or changed/)
  } finally { await rm(cacheDir, { recursive: true, force: true }) }
})

it('aborts in-flight discovery without creating an import job', async () => {
  let signal: AbortSignal | undefined
  const discovery = new PageDiscovery('/tmp/figma-discovery-unused', async (_url, init) => {
    signal = init?.signal ?? undefined
    return new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
    })
  })
  const listing = discovery.list(1, input)
  const rejected = assert.rejects(listing, (error: Error) => error.name === 'AbortError')
  await new Promise<void>((resolve) => setImmediate(resolve))
  discovery.cancel(1)
  await rejected
  assert.equal(signal?.aborted, true)
})