import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { ImportProgress } from '../../shared/design.ts'
import { hydrateDesignStructure, importDesign, loadDesignStructure } from './import-file.ts'

describe('importDesign', () => {
  it('returns a selected-page inventory before fetching descendants or images', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'figma-inventory-'))
    const requests: URL[] = []
    const metadata = { name: 'Demo', version: '42', document: { id: 'doc', type: 'DOCUMENT', name: 'Document', children: [
      { id: 'A', name: 'Page A', type: 'CANVAS' }, { id: 'B', name: 'Page B', type: 'CANVAS' }
    ] } }
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      requests.push(url)
      assert.equal(url.pathname, '/v1/files/FileKey/nodes')
      assert.equal(url.searchParams.get('ids'), 'B')
      assert.equal(url.searchParams.get('depth'), '1')
      assert.equal(url.searchParams.get('version'), '42')
      return Response.json({ nodes: { B: { document: { ...metadata.document.children[1], children: [
        { id: 'frame', name: 'First frame', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 } }
      ] } } } })
    }
    try {
      const file = await loadDesignStructure({ url: 'https://www.figma.com/design/FileKey', token: 'fixture', fileKey: 'FileKey', cacheDir, metadata, selectedPageIds: ['B'], inventoryOnly: true, fetchImpl, onProgress: () => undefined })
      assert.equal(requests.length, 1)
      assert.deepEqual(file.pages.map((page) => page.id), ['B'])
      assert.ok(file.nodes.frame)
      assert.equal(file.structureComplete, false)
      assert.deepEqual(file.pendingNodeIds, ['frame'])
    } finally { await rm(cacheDir, { recursive: true, force: true }) }
  })

  it('hydrates deep details in small batches, preserves parents and images, and publishes complete patches', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'figma-incremental-'))
    const root = { id: 'root', name: 'Root', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 } }
    const metadata = { name: 'Demo', version: '42', document: { id: 'doc', type: 'DOCUMENT', name: 'Document', children: [{ id: 'page', name: 'Page', type: 'CANVAS' }] } }
    const progress: ImportProgress[] = []
    const details: string[][] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      const ids = url.searchParams.get('ids')!.split(',')
      assert.equal(url.searchParams.get('version'), '42')
      if (ids[0] === 'page') return Response.json({ nodes: { page: { document: { ...metadata.document.children[0], children: [root] } } } })
      assert.equal(url.searchParams.get('depth'), '2')
      assert.ok(ids.length <= 4)
      details.push(ids)
      return Response.json({ nodes: Object.fromEntries(ids.map((id) => [id, { document: id === 'root'
        ? { ...root, children: [{ id: 'group', name: 'Group', type: 'GROUP', children: [{ id: 'deep', name: 'Deep frame', type: 'FRAME' }] }] }
        : { id: 'deep', name: 'Deep frame', type: 'FRAME', children: [{ id: 'text', name: 'Text', type: 'TEXT', characters: 'Complete' }] }
      }])) })
    }
    try {
      const options = { url: 'https://www.figma.com/design/FileKey', token: 'fixture', fileKey: 'FileKey', cacheDir, metadata, selectedPageIds: ['page'], inventoryOnly: true, fetchImpl, onProgress: (event: ImportProgress) => progress.push(structuredClone(event)) }
      const file = await loadDesignStructure(options)
      file.nodes.root.imageUrl = 'design://retained-frame-image'
      await hydrateDesignStructure(file, options)
      assert.deepEqual(details, [['root'], ['deep']])
      assert.equal(file.nodes.root.parentId, 'page')
      assert.equal(file.nodes.deep.parentId, 'group')
      assert.equal(file.nodes.text.text, 'Complete')
      assert.equal(file.nodes.root.imageUrl, 'design://retained-frame-image')
      assert.equal(file.structureComplete, true)
      assert.deepEqual(file.pendingNodeIds, [])
      assert.deepEqual(progress.filter((event) => event.nodeDetails).map((event) => event.nodeDetails?.complete), [false, true])
    } finally { await rm(cacheDir, { recursive: true, force: true }) }
  })

  it('does not expand a selected page to every page in a legacy whole-file cache', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'figma-legacy-scope-'))
    const pages = ['A', 'B', 'C'].map((id) => ({ id, name: id, type: 'CANVAS' }))
    const requested: string[] = []
    let version = '42'
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (!url.pathname.endsWith('/nodes')) return Response.json({ name: 'Demo', version, document: { id: 'doc', type: 'DOCUMENT', name: 'Document', children: pages } })
      const id = url.searchParams.get('ids')!
      requested.push(id)
      return Response.json({ nodes: { [id]: { document: { ...pages.find((page) => page.id === id), children: [{ id: `${id}-text`, name: id, type: 'TEXT', characters: id }] } } } })
    }
    try {
      const options = { url: 'https://www.figma.com/design/FileKey/Demo', token: 'fixture', fileKey: 'FileKey', cacheDir, fetchImpl, onProgress: () => undefined }
      const legacy = await loadDesignStructure(options)
      assert.deepEqual(legacy.pages.map((page) => page.id), ['A', 'B', 'C'])
      requested.length = 0
      const fromCache = await loadDesignStructure({ ...options, cachedDesign: legacy, selectedPageIds: ['B'] })
      assert.deepEqual(requested, [])
      assert.deepEqual(fromCache.pages.map((page) => page.id), ['B'])
      assert.deepEqual(Object.keys(fromCache.nodes), ['B-text'])
      assert.equal(fromCache.scopedImport, true)
      assert.deepEqual(legacy.pages.map((page) => page.id), ['A', 'B', 'C'])
      version = '43'
      const refreshed = await loadDesignStructure({ ...options, cachedDesign: legacy, selectedPageIds: ['B'] })
      assert.deepEqual(requested, ['B'])
      assert.deepEqual(refreshed.pages.map((page) => page.id), ['B'])
      assert.equal(refreshed.nodes['A-text'], undefined)
      assert.equal(refreshed.nodes['C-text'], undefined)
    } finally { await rm(cacheDir, { recursive: true, force: true }) }
  })

  it('loads only selected pages and adds pages without refetching same-version cached pages', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'figma-selected-'))
    const pages = ['A', 'B', 'C'].map((id) => ({ id, name: id, type: 'CANVAS' }))
    const requested: string[] = []
    let version = '42'
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      assert.ok(!url.pathname.includes('/images/'))
      if (!url.pathname.endsWith('/nodes')) return Response.json({ name: 'Demo', version, styles: { brand: { name: 'Brand', styleType: 'FILL' } }, document: { id: 'doc', type: 'DOCUMENT', name: 'Document', children: pages } })
      const id = url.searchParams.get('ids')!
      requested.push(id)
      assert.equal(url.searchParams.get('version'), version)
      return Response.json({ nodes: { [id]: { document: { ...pages.find((page) => page.id === id), children: [{ id: `${id}-text`, name: 'Text', type: 'TEXT', characters: id, ...(id === 'B' ? { styles: { fill: 'brand' }, fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] } : {}) }] } } } })
    }
    try {
      const options = { url: 'https://www.figma.com/design/FileKey/Demo', token: 'fixture', fileKey: 'FileKey', cacheDir, fetchImpl, onProgress: () => undefined }
      const first = await loadDesignStructure({ ...options, selectedPageIds: ['B'] })
      assert.deepEqual(requested, ['B'])
      assert.deepEqual(first.pages.map((page) => page.id), ['B'])
      assert.equal(first.nodes['A-text'], undefined)
      assert.equal(first.scopedImport, true)
      const added = await loadDesignStructure({ ...options, cachedDesign: first, selectedPageIds: ['A', 'A'] })
      assert.deepEqual(requested, ['B', 'A'])
      assert.deepEqual(added.pages.map((page) => page.id), ['A', 'B'])
      assert.equal(added.nodes['B-text']?.text, 'B')
      assert.deepEqual(added.styles, first.styles)
      assert.ok(first.styles?.[0]?.kind === 'color' && first.styles[0].paints.length > 0)
      assert.deepEqual(first.pages.map((page) => page.id), ['B'])
      version = '43'
      const refreshed = await loadDesignStructure({ ...options, cachedDesign: added, selectedPageIds: ['A'] })
      assert.deepEqual(requested, ['B', 'A', 'A', 'B'])
      assert.equal(refreshed.version, '43')
      await assert.rejects(loadDesignStructure({ ...options, selectedPageIds: [] }), /Select at least one/)
      await assert.rejects(loadDesignStructure({ ...options, selectedPageIds: ['missing'] }), /Select at least one/)
    } finally { await rm(cacheDir, { recursive: true, force: true }) }
  })

  it('merges page component tables and refreshes same-version caches lacking metadata capabilities', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'figma-metadata-'))
    let pageRequests = 0
    const page = { id: 'page', name: 'Page', type: 'CANVAS', children: [{ id: 'instance', name: 'Button', type: 'INSTANCE', componentId: 'main', componentProperties: { Disabled: { type: 'BOOLEAN', value: false } } }] }
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/nodes')) {
        pageRequests += 1
        return Response.json({ nodes: { page: { document: page, components: { main: { key: 'published-key', remote: true } } } } })
      }
      return Response.json({ name: 'Demo', version: '42', document: { id: 'document', name: 'Document', type: 'DOCUMENT', children: [{ ...page, children: [] }] } })
    }
    try {
      const options = { url: 'https://www.figma.com/design/FileKey/Demo', token: 'fixture', fileKey: 'FileKey', cacheDir, fetchImpl, onProgress: () => undefined }
      const first = await loadDesignStructure(options)
      assert.equal(first.nodes.instance?.inspect?.component?.key, 'published-key')
      const cached = await loadDesignStructure({ ...options, cachedDesign: first })
      assert.equal(cached, first)
      assert.equal(pageRequests, 1)
      const oldCache = { ...first, metadataVersion: undefined }
      const refreshed = await loadDesignStructure({ ...options, cachedDesign: oldCache })
      assert.notEqual(refreshed, oldCache)
      assert.equal(pageRequests, 2)
      assert.equal(refreshed.metadataVersion, 1)
    } finally { await rm(cacheDir, { recursive: true, force: true }) }
  })

  it('batches frame requests, reports frame progress, and reuses cached renders', async () => {
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'figma-import-'))
    const frames = Array.from({ length: 8 }, (_, index) => ({
      id: `2:${index}`, name: `Frame ${index}`, type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 }
    }))
    const page = { id: '1:1', name: 'Page', type: 'CANVAS', children: frames }
    const batches: string[][] = []
    const progress: ImportProgress[] = []
    let downloading = 0
    let peakDownloads = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.hostname === 'cdn.example') {
        downloading += 1
        peakDownloads = Math.max(peakDownloads, downloading)
        return new Response(new ReadableStream({
          start(controller) {
            setImmediate(() => {
              downloading -= 1
              controller.enqueue(new TextEncoder().encode('image bytes'))
              controller.close()
            })
          }
        }))
      }
      if (url.pathname.includes('/images/')) {
        const ids = url.searchParams.get('ids')!.split(',')
        batches.push(ids)
        return Response.json({ images: Object.fromEntries(ids.map((id) => [id, `https://cdn.example/${id}.png`])) })
      }
      if (url.pathname.endsWith('/nodes')) return Response.json({ nodes: { '1:1': { document: page } } })
      return Response.json({ name: 'Demo', version: '42', document: {
        id: '0:0', name: 'Document', type: 'DOCUMENT', children: [{ ...page, children: [] }]
      } })
    }
    try {
      const options = {
        url: 'https://www.figma.com/design/FileKey/Demo', token: 'token',
        fileKey: 'FileKey', cacheDir, fetchImpl,
        onProgress: (event: ImportProgress) => progress.push(event)
      }
      const file = await importDesign(options)
      assert.deepEqual(batches, [['2:0', '2:1', '2:2', '2:3', '2:4', '2:5'], ['2:6', '2:7']])
      assert.equal(peakDownloads, 4)
      assert.deepEqual(progress.flatMap((event) => event.completedFrames === undefined ? [] : [event.completedFrames]), [0, 1, 2, 3, 4, 5, 6, 7, 8, 8])
      assert.equal(progress[0]?.completedPages, 0)
      assert.equal(progress.at(-1)?.completedPages, 1)
      assert.equal(progress.at(-1)?.totalFrames, 8)
      assert.ok(frames.every((frame) => file.nodes[frame.id]?.imageUrl))
      await importDesign(options)
      assert.equal(batches.length, 2)
    } finally {
      await rm(cacheDir, { recursive: true, force: true })
    }
  })

  it('fetches metadata and complete pages in metadata order at the same version', async () => {
    const pages = [
      { id: '1:1', name: 'First', type: 'CANVAS' },
      { id: '1:2', name: 'Second', type: 'CANVAS' }
    ]
    const requests: URL[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      requests.push(url)
      if (!url.pathname.endsWith('/nodes')) {
        assert.equal(url.searchParams.get('depth'), '1')
        return Response.json({ name: 'Demo', version: '42', document: {
          id: '0:0', name: 'Document', type: 'DOCUMENT', children: pages
        } })
      }
      assert.equal(url.searchParams.get('version'), '42')
      assert.equal(url.searchParams.get('depth'), '6')
      const page = pages.find((item) => item.id === url.searchParams.get('ids'))!
      return Response.json({ nodes: { [page.id]: {
        document: { ...page, children: [{ id: `${page.id}:child`, name: 'Nested text', type: 'TEXT', characters: 'Hello' }] }
      } } })
    }
    const file = await importDesign({
      url: 'https://www.figma.com/design/AbCdEf123456/Demo', token: 'token',
      fileKey: 'AbCdEf123456', cacheDir: '/tmp/figma-cache', fetchImpl,
      onProgress: () => undefined
    })
    assert.deepEqual(requests.map((url) => url.searchParams.get('ids')), [null, '1:1', '1:2'])
    assert.deepEqual(file.pages.map((page) => page.id), ['1:1', '1:2'])
    assert.equal(file.nodes['1:1:child']?.text, 'Hello')
    assert.equal(file.nodes['1:2:child']?.text, 'Hello')
    assert.equal(file.version, '42')
  })

  it('loads at most two page structures concurrently without starting image renders', async () => {
    const pages = Array.from({ length: 5 }, (_, index) => ({ id: `1:${index}`, name: `Page ${index}`, type: 'CANVAS' }))
    let active = 0
    let peak = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      assert.ok(!url.pathname.includes('/images/'))
      if (!url.pathname.endsWith('/nodes')) return Response.json({ name: 'Demo', version: '42', document: {
        id: '0:0', name: 'Document', type: 'DOCUMENT', children: pages
      } })
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>((resolve) => setImmediate(resolve))
      active -= 1
      const page = pages.find((item) => item.id === url.searchParams.get('ids'))!
      return Response.json({ nodes: { [page.id]: { document: page } } })
    }
    const file = await loadDesignStructure({
      url: 'https://www.figma.com/design/FileKey/Demo', token: 'token', fileKey: 'FileKey',
      cacheDir: '/tmp/figma-cache', fetchImpl, onProgress: () => undefined
    })
    assert.equal(peak, 2)
    assert.deepEqual(file.pages.map((page) => page.id), pages.map((page) => page.id))
    assert.equal(file.structureComplete, true)
  })

  it('hydrates deep page trees in bounded batches without dropping descendants', async () => {
    let nodeBatchRequests = 0
    const leaf = { id: 'leaf', name: 'Deep text', type: 'TEXT', characters: 'Preserved' }
    const nestedFrame = { id: 'nested-frame', name: 'Nested', type: 'FRAME', children: [leaf] }
    const branch = { id: 'branch', name: 'Branch', type: 'GROUP', children: [nestedFrame] }
    const deepChildren = Array.from({ length: 5 }, (_, index) => ({
      id: `level-${index + 1}`,
      name: `Level ${index + 1}`,
      type: 'GROUP',
      children: [] as typeof branch[]
    })).reduceRight((children, node) => [{ ...node, children }], [branch])
    const page = { id: '1:1', name: 'Page', type: 'CANVAS', children: deepChildren }
    const boundaryNode = deepChildren[0]!.children[0]!.children[0]!.children[0]!.children[0]!
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/nodes')) {
        nodeBatchRequests += 1
        const ids = url.searchParams.get('ids')!.split(',')
        if (ids.includes('level-5')) return Response.json({ nodes: { 'level-5': { document: boundaryNode } } })
        return Response.json({ nodes: { '1:1': { document: page } } })
      }
      return Response.json({ name: 'Demo', version: '42', document: {
        id: '0:0', name: 'Document', type: 'DOCUMENT', children: [{ ...page, children: [] }]
      } })
    }
    const design = await loadDesignStructure({
      url: 'https://www.figma.com/design/FileKey/Demo', token: 'token', fileKey: 'FileKey',
      cacheDir: '/tmp/figma-cache', fetchImpl, onProgress: () => undefined
    })
    assert.equal(nodeBatchRequests, 2)
    assert.equal(design.nodes.leaf?.text, 'Preserved')
  })

  it('rejects missing or mismatched pages instead of silently importing partial content', async () => {
    for (const nodes of [{}, { '1:1': { document: { id: 'wrong', name: 'Wrong', type: 'CANVAS' } } }]) {
      const fetchImpl: typeof fetch = async (input) => {
        if (new URL(String(input)).pathname.endsWith('/nodes')) return Response.json({ nodes })
        return Response.json({ name: 'Demo', version: '42', document: {
          id: '0:0', name: 'Document', type: 'DOCUMENT',
          children: [{ id: '1:1', name: 'First', type: 'CANVAS' }]
        } })
      }
      await assert.rejects(() => importDesign({
        url: 'https://www.figma.com/design/AbCdEf123456/Demo', token: 'token',
        fileKey: 'AbCdEf123456', cacheDir: '/tmp/figma-cache', fetchImpl,
        onProgress: () => undefined
      }), /Import stopped to avoid missing content/)
    }
  })

  it('identifies the page when its structure request times out', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      if (new URL(String(input)).pathname.endsWith('/nodes')) throw new DOMException('Timed out', 'TimeoutError')
      return Response.json({ name: 'Demo', version: '42', document: {
        id: '0:0', name: 'Document', type: 'DOCUMENT',
        children: [{ id: '1:1', name: 'Large page', type: 'CANVAS' }]
      } })
    }
    await assert.rejects(() => loadDesignStructure({
      url: 'https://www.figma.com/design/FileKey/Demo', token: 'token', fileKey: 'FileKey',
      cacheDir: '/tmp/figma-cache', fetchImpl, onProgress: () => undefined
    }), /structure of page "Large page" timed out|page "Large page" structure request timed out/)
  })

  it('reports which required fields are missing from the Figma file response', async () => {
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ document: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })

    await assert.rejects(
      () => importDesign({
        url: 'https://www.figma.com/design/AbCdEf123456/Demo',
        token: 'token',
        fileKey: 'AbCdEf123456',
        cacheDir: '/tmp/figma-cache',
        fetchImpl,
        onProgress: () => undefined
      }),
      /missing name and version\. Received fields: document\./
    )
  })
})