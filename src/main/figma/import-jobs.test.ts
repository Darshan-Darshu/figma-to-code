import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { ImportProgress } from '../../shared/design.ts'
import { ImportJobManager } from './import-jobs.ts'
import { readStoredDesign } from './recents.ts'

async function fixture(intercept?: (url: URL, init?: RequestInit) => Promise<Response | undefined>) {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'figma-jobs-'))
  const events: ImportProgress[] = []
  const requests: URL[] = []
  let version = '42'
  const pages = [1, 2, 3].map((index) => ({
    id: `1:${index}`, name: `Page ${index}`, type: 'CANVAS',
    children: [{ id: `2:${index}`, name: `Frame ${index}`, type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 } }]
  }))
  const fetchImpl: typeof fetch = async (input, init) => {
    init?.signal?.throwIfAborted()
    const url = new URL(String(input))
    requests.push(url)
    const overridden = await intercept?.(url, init)
    if (overridden) return overridden
    if (url.hostname === 'cdn.example') return new Response('image bytes')
    if (url.pathname.includes('/images/')) {
      assert.equal(url.searchParams.get('version'), version)
      const ids = url.searchParams.get('ids')!.split(',')
      return Response.json({ images: Object.fromEntries(ids.map((id) => [id, `https://cdn.example/${id}`])) })
    }
    if (url.pathname.endsWith('/nodes')) {
      const ids = url.searchParams.get('ids')!.split(',')
      return Response.json({ nodes: Object.fromEntries(ids.map((id) => {
        const document = [...pages, ...pages.flatMap((page) => page.children)].find((item) => item.id === id)!
        return [id, { document }]
      })) })
    }
    return Response.json({ name: 'Demo', version, document: {
      id: '0:0', name: 'Document', type: 'DOCUMENT', children: pages.map((page) => ({ ...page, children: [] }))
    } })
  }
  const manager = new ImportJobManager(cacheDir, (_owner, progress) => events.push(progress), fetchImpl)
  return {
    manager, cacheDir, events, requests,
    setVersion(next: string) { version = next },
    async cleanup() { await manager.stopAll(); await fs.rm(cacheDir, { recursive: true, force: true }) }
  }
}

const input = { url: 'https://www.figma.com/design/FileKey/Demo', token: 'job-token' }

describe('progressive import jobs', () => {
  it('opens before stalled details, paints early, checkpoints pause, and resumes details on reopen', async () => {
    let blocked = true
    let detailStarted!: () => void
    let imageStarted!: () => void
    const details = new Promise<void>((resolve) => { detailStarted = resolve })
    const image = new Promise<void>((resolve) => { imageStarted = resolve })
    const test = await fixture(async (url, init) => {
      if (url.pathname.endsWith('/nodes') && url.searchParams.get('ids') === '2:2') {
        return Response.json({ nodes: { '2:2': { document: {
          id: '2:2', name: 'Frame 2', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
          children: [{ id: '3:2', name: 'Group', type: 'GROUP', children: [
            { id: '4:2', name: 'Nested frame', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 50, height: 50 } }
          ] }]
        } } } })
      }
      if (url.pathname.endsWith('/nodes') && url.searchParams.get('ids') === '4:2' && blocked) {
        detailStarted()
        return new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })
        })
      }
      if (url.pathname.endsWith('/nodes') && url.searchParams.get('ids') === '4:2') {
        return Response.json({ nodes: { '4:2': { document: {
          id: '4:2', name: 'Nested frame', type: 'FRAME', children: [{ id: '5:2', name: 'Text', type: 'TEXT', characters: 'Resumed' }]
        } } } })
      }
      if (url.hostname === 'cdn.example') imageStarted()
      return undefined
    })
    const metadata = { name: 'Demo', version: '42', document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [{ id: '1:2', name: 'Page 2', type: 'CANVAS' }] } }
    try {
      const ready = await test.manager.load(1, 'FileKey', input, { metadata, selectedPageIds: ['1:2'] })
      assert.equal(ready.file.structureComplete, false)
      assert.deepEqual(ready.file.pendingNodeIds, ['2:2'])
      assert.equal(test.requests.length, 1)
      assert.equal(test.requests[0].searchParams.get('depth'), '1')
      test.manager.start(1, ready.jobId)
      await Promise.all([details, image])
      assert.ok(!test.events.some((event) => event.phase === 'complete'))
      await assert.rejects(test.manager.withAssets(1, 'FileKey', async () => 'export'), /Node details are still loading/)
      await test.manager.pause(1, ready.jobId)
      const stored = await readStoredDesign(test.cacheDir, 'FileKey')
      assert.deepEqual(stored?.pendingNodeIds, ['4:2'])
      assert.equal(stored?.structureComplete, false)
      assert.equal(stored?.nodes['2:2']?.childIds[0], '3:2')
      blocked = false
      const reopened = await test.manager.adopt(1, stored!, '', input.url)
      test.manager.start(1, reopened.jobId)
      await assert.rejects(test.manager.finish(1, 'FileKey'), /Image loading is incomplete/)
      test.setVersion('43')
      await assert.rejects(test.manager.resumeWithToken(1, reopened.jobId, input.token, async () => undefined), /file changed since this checkpoint/)
      test.setVersion('42')
      let savedToken = ''
      assert.equal(await test.manager.resumeWithToken(1, reopened.jobId, input.token, async (value) => { savedToken = value }), true)
      assert.equal(savedToken, input.token)
      await test.manager.finish(1, 'FileKey')
      assert.equal(reopened.file.structureComplete, true)
      assert.deepEqual(reopened.file.pendingNodeIds, [])
      assert.equal(reopened.file.nodes['5:2']?.text, 'Resumed')
      assert.ok(test.events.some((event) => event.jobId === reopened.jobId && event.nodeDetails?.complete))
      assert.deepEqual(test.requests.filter((url) => url.pathname.endsWith('/nodes')).map((url) => url.searchParams.get('ids')),
        ['1:2', '2:2', '4:2', '4:2'])
    } finally { await test.cleanup() }
  })

  it('imports only chosen pages, renders only their images, and persists additive scope', async () => {
    const test = await fixture()
    const metadata = { name: 'Demo', version: '42', document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [1, 2, 3].map((index) => ({ id: `1:${index}`, name: `Page ${index}`, type: 'CANVAS' })) } }
    try {
      const first = await test.manager.load(1, 'FileKey', input, { metadata, selectedPageIds: ['1:2'], sessionId: 'selection-session' })
      assert.deepEqual(test.requests.map((url) => url.searchParams.get('ids')), ['1:2'])
      assert.ok(test.events.some((event) => event.phase === 'loading' && event.sessionId === 'selection-session' && event.version === '42' && event.jobId === first.jobId && event.pageId === '1:2'))
      assert.ok(!test.requests.some((url) => url.pathname.includes('/images/')))
      await test.manager.finish(1, 'FileKey')
      assert.deepEqual(test.requests.filter((url) => url.pathname.includes('/images/')).map((url) => url.searchParams.get('ids')), ['2:2'])
      const next = await test.manager.load(1, 'FileKey', input, { metadata, selectedPageIds: ['1:1'] })
      assert.deepEqual(next.file.pages.map((page) => page.id), ['1:1', '1:2'])
      assert.deepEqual(test.requests.filter((url) => url.pathname.endsWith('/nodes')).map((url) => url.searchParams.get('ids')), ['1:2', '2:2', '1:1'])
      assert.equal(test.manager.start(1, first.jobId), false)
      await test.manager.finish(1, 'FileKey')
      assert.deepEqual(test.requests.filter((url) => url.pathname.includes('/images/')).map((url) => url.searchParams.get('ids')), ['2:2', '2:1'])
      const stored = await readStoredDesign(test.cacheDir, 'FileKey')
      assert.equal(stored?.scopedImport, true)
      assert.deepEqual(stored?.pages.map((page) => page.id), ['1:1', '1:2'])
      const restored = await test.manager.adopt(1, stored!, input.token, input.url)
      assert.deepEqual(restored.file.pages.map((page) => page.id), ['1:1', '1:2'])
      assert.ok(!test.requests.some((url) => url.searchParams.get('ids') === '1:3'))
    } finally { await test.cleanup() }
  })

  it('drains an interrupted old download before reimporting the same file', async () => {
    let blocked = true
    let downloading!: () => void
    const started = new Promise<void>((resolve) => { downloading = resolve })
    const test = await fixture(async (url, init) => {
      if (url.hostname !== 'cdn.example' || !blocked) return undefined
      downloading()
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    })
    try {
      const first = await test.manager.load(1, 'FileKey', input)
      test.manager.start(1, first.jobId)
      await started
      blocked = false
      const replacement = await test.manager.load(1, 'FileKey', input)
      const boundary = test.events.length
      await test.manager.finish(1, 'FileKey')
      assert.ok(test.events.slice(boundary).every((event) => event.jobId === replacement.jobId))
      assert.equal(test.events.at(-1)?.phase, 'complete')
      assert.ok(replacement.file.nodes['2:1']?.imageUrl)
    } finally { await test.cleanup() }
  })

  it('pauses an in-flight image download and resumes without losing structure', async () => {
    let blocked = true
    let downloading!: () => void
    const started = new Promise<void>((resolve) => { downloading = resolve })
    const test = await fixture(async (url, init) => {
      if (url.hostname !== 'cdn.example' || !blocked) return undefined
      downloading()
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    })
    try {
      const ready = await test.manager.load(1, 'FileKey', input)
      test.manager.start(1, ready.jobId)
      await started
      await test.manager.pause(1, ready.jobId)
      assert.equal(test.events.at(-1)?.phase, 'paused')
      assert.ok(ready.file.nodes['2:3'])
      blocked = false
      test.manager.start(1, ready.jobId)
      await test.manager.finish(1, 'FileKey')
      assert.equal(test.events.at(-1)?.phase, 'complete')
      assert.ok(ready.file.nodes['2:1']?.imageUrl)
    } finally { await test.cleanup() }
  })

  it('uses the newly selected page after the current batch', async () => {
    let prioritize: () => void = () => undefined
    const test = await fixture(async (url) => {
      if (url.pathname.includes('/images/') && url.searchParams.get('ids') === '2:1') prioritize()
      return undefined
    })
    try {
      const ready = await test.manager.load(1, 'FileKey', input)
      prioritize = () => test.manager.prioritize(1, ready.jobId, '1:3')
      await test.manager.finish(1, 'FileKey')
      assert.deepEqual(test.requests.filter((url) => url.pathname.includes('/images/')).map((url) => url.searchParams.get('ids')),
        ['2:1', '2:3', '2:2'])
    } finally { await test.cleanup() }
  })

  it('reports missing renders as incomplete rather than successful', async () => {
    const test = await fixture(async (url) => url.pathname.includes('/images/') ? Response.json({ images: {} }) : undefined)
    try {
      await test.manager.load(1, 'FileKey', input)
      await assert.rejects(() => test.manager.finish(1, 'FileKey'), /Image loading is incomplete/)
      assert.equal(test.events.at(-1)?.phase, 'failed')
      assert.match(test.events.at(-1)?.message ?? '', /missing images/)
      assert.ok(!test.events.some((event) => event.phase === 'complete'))
    } finally { await test.cleanup() }
  })

  it('pauses on a long rate limit instead of starting more render requests', async () => {
    const test = await fixture(async (url) => url.pathname.includes('/images/')
      ? new Response('{"err":"limited"}', { status: 429, headers: { 'retry-after': '600' } }) : undefined)
    try {
      await test.manager.load(1, 'FileKey', { ...input, token: 'paused-job-token' })
      await assert.rejects(() => test.manager.finish(1, 'FileKey'), /Image loading is incomplete/)
      assert.equal(test.events.at(-1)?.phase, 'paused')
      assert.equal(test.requests.filter((url) => url.pathname.includes('/images/')).length, 1)
    } finally { await test.cleanup() }
  })

  it('returns every node before starting images and waits for the matching ready acknowledgement', async () => {
    const test = await fixture()
    try {
      const ready = await test.manager.load(1, 'FileKey', input)
      assert.equal(ready.file.pages.length, 3)
      assert.ok(ready.file.nodes['2:3'])
      assert.ok(!test.requests.some((url) => url.pathname.includes('/images/')))
      assert.equal(test.manager.start(1, 'stale-id'), false)
      test.manager.prioritize(1, ready.jobId, '1:3')
      assert.equal(test.manager.start(1, ready.jobId), true)
      await test.manager.finish(1, 'FileKey')
      assert.equal(test.requests.find((url) => url.pathname.includes('/images/'))?.searchParams.get('ids'), '2:3')
      assert.ok(test.events.every((event) => event.jobId === ready.jobId && event.version === '42'))
      assert.equal(test.events.at(-1)?.phase, 'complete')
      assert.equal(test.events.at(-1)?.completedPages, 3)
      assert.ok([1, 2, 3].every((index) => ready.file.nodes[`2:${index}`]?.imageUrl))
    } finally { await test.cleanup() }
  })

  it('reuses same-version complete structure and refreshes changed versions', async () => {
    const test = await fixture()
    try {
      await test.manager.load(1, 'FileKey', input)
      assert.equal(test.requests.filter((url) => url.pathname.endsWith('/nodes')).length, 3)
      await test.manager.load(1, 'FileKey', input)
      assert.equal(test.requests.filter((url) => url.pathname.endsWith('/nodes')).length, 3)
      test.setVersion('43')
      const next = await test.manager.load(1, 'FileKey', input)
      assert.equal(next.file.version, '43')
      assert.equal(test.requests.filter((url) => url.pathname.endsWith('/nodes')).length, 6)
    } finally { await test.cleanup() }
  })

  it('rejects old job controls after reimporting the same file', async () => {
    const test = await fixture()
    try {
      const first = await test.manager.load(1, 'FileKey', input)
      const next = await test.manager.load(1, 'FileKey', input)
      assert.notEqual(first.jobId, next.jobId)
      await test.manager.cancel(1, first.jobId)
      assert.equal(test.manager.start(1, first.jobId), false)
      assert.equal(test.manager.start(1, next.jobId), true)
      await test.manager.finish(1, 'FileKey')
      assert.ok(test.events.every((event) => event.jobId === next.jobId))
    } finally { await test.cleanup() }
  })

  it('cancels a job before rendering and allows a later import to resume', async () => {
    const test = await fixture()
    try {
      const ready = await test.manager.load(1, 'FileKey', input)
      await test.manager.cancel(1, ready.jobId)
      assert.equal(test.manager.start(1, ready.jobId), false)
      assert.ok(!test.requests.some((url) => url.pathname.includes('/images/')))
      const resumed = await test.manager.load(1, 'FileKey', input)
      assert.equal(test.manager.start(1, resumed.jobId), true)
      await test.manager.finish(1, 'FileKey')
      assert.equal(test.events.at(-1)?.phase, 'complete')
    } finally { await test.cleanup() }
  })
})