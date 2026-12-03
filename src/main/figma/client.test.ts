import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { describe, it } from 'node:test'
import { downloadSvg } from './cache.ts'
import { FigmaApiError, fetchFigmaFile, fetchFigmaPage, renderNodeImages, withFigmaRequestContext, type FigmaRequestEvent } from './client.ts'

describe('fetchFigmaFile response handling', () => {
  it('reports request stages and declared size without logging credentials or file identity', async () => {
    const events: FigmaRequestEvent[] = []
    await withFigmaRequestContext({ onRequest: (event) => events.push(event) }, () => fetchFigmaFile('SensitiveFileKey', 'secret-fixture-token', async () =>
      Response.json({ name: 'Demo' }, { headers: { 'content-length': '15' } }), 1))
    assert.deepEqual(events.map((event) => event.stage), ['queued', 'headers', 'complete'])
    assert.equal(events[0].kind, 'pages')
    assert.equal(events[0].depth, 1)
    assert.equal(events[1].declaredBytes, 15)
    assert.equal(events[1].status, 200)
    assert.ok(events[2].elapsedMs !== undefined)
    assert.ok(!JSON.stringify(events).includes('secret-fixture-token'))
    assert.ok(!JSON.stringify(events).includes('SensitiveFileKey'))
  })

  it('limits concurrent API requests through body completion', async () => {
    let active = 0
    let peak = 0
    const fetchImpl: typeof fetch = async () => {
      active += 1
      peak = Math.max(peak, active)
      return new Response(new ReadableStream({
        start(controller) {
          setImmediate(() => {
            active -= 1
            controller.enqueue(new TextEncoder().encode('{"name":"Demo"}'))
            controller.close()
          })
        }
      }))
    }
    await Promise.all(Array.from({ length: 8 }, () => fetchFigmaFile('FileKey', 'concurrency-token', fetchImpl)))
    assert.equal(peak, 2)
    assert.equal(active, 0)
  })

  it('returns a valid JSON response unchanged', async () => {
    const payload = { name: 'Demo', version: '1', document: { type: 'DOCUMENT' } }
    const fetchImpl: typeof fetch = async () => Response.json(payload)
    assert.deepEqual(await fetchFigmaFile('FileKey', 'token', fetchImpl), payload)
  })

  it('identifies an HTML response without including its contents', async () => {
    const fetchImpl: typeof fetch = async () => new Response('<html>private response</html>', {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    })
    await assert.rejects(() => fetchFigmaFile('FileKey', 'token', fetchImpl), {
      name: 'FigmaApiError',
      message: 'Figma API returned invalid JSON (HTTP 200, content type: text/html). Check whether a proxy, VPN, or sign-in page is intercepting the request.'
    })
  })

  it('identifies malformed JSON instead of treating it as a missing document', async () => {
    const fetchImpl: typeof fetch = async () => new Response('{"document":', {
      headers: { 'content-type': 'application/json' }
    })
    await assert.rejects(() => fetchFigmaFile('FileKey', 'token', fetchImpl), {
      name: 'FigmaApiError',
      message: 'Figma API returned invalid JSON (HTTP 200, content type: application/json).'
    })
  })

  it('retries an interrupted body and returns the complete file', async () => {
    let calls = 0
    const payload = { name: 'Demo', version: '1', document: { type: 'DOCUMENT' } }
    const fetchImpl: typeof fetch = async (input, init) => {
      calls += 1
      assert.equal(String(input), 'https://api.figma.com/v1/files/FileKey?depth=1')
      assert.equal((init?.headers as Record<string, string>)['X-Figma-Token'], 'token')
      if (calls === 1) return new Response(new ReadableStream({
        start(controller) { controller.error(new TypeError('terminated')) }
      }))
      return Response.json(payload)
    }
    assert.deepEqual(await fetchFigmaFile('FileKey', 'token', fetchImpl, 1), payload)
    assert.equal(calls, 2)
  })

  it('stops after three interrupted downloads with an actionable error', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      return new Response(new ReadableStream({
        start(controller) { controller.error(new TypeError('terminated')) }
      }))
    }
    await assert.rejects(() => fetchFigmaFile('FileKey', 'token', fetchImpl), {
      name: 'FigmaApiError',
      message: 'The Figma file download was interrupted after 3 attempts. Check your network or VPN/proxy connection and try again.'
    })
    assert.equal(calls, 3)
  })

  it('retries a connection reset before the response headers', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      if (calls === 1) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })
      return Response.json({ name: 'Demo' })
    }
    assert.deepEqual(await fetchFigmaFile('FileKey', 'token', fetchImpl), { name: 'Demo' })
    assert.equal(calls, 2)
  })

  it('retries only the interrupted page and preserves its version and styles', async () => {
    let calls = 0
    const document = { id: '1:2', name: 'Page', type: 'CANVAS', children: [] }
    const styles = { 'S:fill': { name: 'Primary', styleType: 'FILL' } }
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1
      const url = new URL(String(input))
      assert.equal(url.pathname, '/v1/files/FileKey/nodes')
      assert.equal(url.searchParams.get('ids'), '1:2')
      assert.equal(url.searchParams.get('version'), '42')
      if (calls === 1) return new Response(new ReadableStream({
        start(controller) { controller.error(new TypeError('terminated')) }
      }))
      return Response.json({ nodes: { '1:2': { document, styles } } })
    }
    assert.deepEqual(await fetchFigmaPage('FileKey', '1:2', '42', 'token', fetchImpl), { document, styles })
    assert.equal(calls, 2)
  })

  it('preserves cancellation without retrying', async () => {
    let calls = 0
    const failure = new DOMException('Cancelled', 'AbortError')
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      return new Response(new ReadableStream({
        start(controller) { controller.error(failure) }
      }))
    }
    await assert.rejects(() => fetchFigmaFile('FileKey', 'token', fetchImpl), (error) => error === failure)
    assert.equal(calls, 1)
  })

  it('allows cancellation during the retry delay', async () => {
    let calls = 0
    const controller = new AbortController()
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      setTimeout(() => controller.abort(), 10)
      return new Response(new ReadableStream({
        start(stream) { stream.error(new TypeError('terminated')) }
      }))
    }
    await assert.rejects(
      () => withFigmaRequestContext({ signal: controller.signal }, () => fetchFigmaFile('FileKey', 'token', fetchImpl)),
      { name: 'AbortError' }
    )
    assert.equal(calls, 1)
  })

  it('preserves authorization errors even when the response is HTML', async () => {
    const fetchImpl: typeof fetch = async () => new Response('<html>Forbidden</html>', { status: 403 })
    await assert.rejects(() => fetchFigmaFile('FileKey', 'token', fetchImpl), {
      name: 'FigmaApiError',
      message: 'Figma rejected the token, or this account cannot open the file.'
    })
  })
})

describe('renderNodeImages', { concurrency: 1 }, () => {
  it('stops instead of waiting for a long Retry-After interval', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      return new Response('{"err":"rate limit"}', { status: 429, headers: { 'retry-after': '600' } })
    }
    await assert.rejects(() => renderNodeImages('FileKey', ['1:2'], 'long-wait-token', fetchImpl),
      (error: unknown) => error instanceof FigmaApiError && error.status === 429)
    assert.equal(calls, 1)
  })

  it('bounds the time spent waiting for a render response body', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"images":')
    })
    await listen(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')
    const fetchImpl: typeof fetch = async (_input, init) => fetch(`http://127.0.0.1:${address.port}`, init)
    try {
      await assert.rejects(
        () => withFigmaRequestContext({ timeoutMs: 50 }, () => renderNodeImages('FileKey', ['1:2'], 'token', fetchImpl)),
        (error: unknown) => error instanceof FigmaApiError && error.status === 504 && error.message.includes('image render')
      )
    } finally {
      server.closeAllConnections()
      await close(server)
    }
  })

  it('cancels a render image download while reading its body', async () => {
    const controller = new AbortController()
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'image/png' })
      response.write('partial image')
      controller.abort()
    })
    await listen(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')
    try {
      await assert.rejects(
        () => withFigmaRequestContext({ signal: controller.signal },
          () => downloadSvg(`http://127.0.0.1:${address.port}`, '/unused/render.png')),
        { name: 'AbortError' }
      )
    } finally {
      server.closeAllConnections()
      await close(server)
    }
  })

  it('bounds a stalled render image download', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'image/png' })
      response.write('partial image')
    })
    await listen(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')
    try {
      await assert.rejects(
        () => withFigmaRequestContext({ timeoutMs: 50 },
          () => downloadSvg(`http://127.0.0.1:${address.port}`, '/unused/render.png')),
        (error: unknown) => error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      )
    } finally {
      server.closeAllConnections()
      await close(server)
    }
  })

  it('retries a rate limit and keeps a null render for one node', async () => {
    let calls = 0
    let requestUrl = ''
    const server = createServer((request, response) => {
      calls += 1
      requestUrl = request.url ?? ''
      if (calls === 1) {
        response.writeHead(429, { 'retry-after': '0' })
        response.end('{"err":"rate limit"}')
        return
      }
      const ids = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('ids')?.split(',') ?? []
      const images = Object.fromEntries(ids.map((id, index) => [decodeURIComponent(id), index === 0 ? 'https://cdn.example/a.svg' : null]))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ images }))
    })
    await listen(server)

    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')

    const original = globalThis.fetch
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = new URL(String(input))
      url.protocol = 'http:'
      url.hostname = '127.0.0.1'
      url.port = String(address.port)
      return original(url, init)
    }) as typeof fetch

    try {
      const images = await renderNodeImages('AbCdEf123456', ['1:2', '1:3'], 'token')
      assert.equal(images.get('1:2'), 'https://cdn.example/a.svg')
      assert.equal(images.get('1:3'), null)
      assert.equal(calls, 2)
      assert.equal(server.requestsToken, 'token')
      const params = new URL(requestUrl, 'http://127.0.0.1').searchParams
      assert.equal(params.get('format'), 'png')
      assert.equal(params.get('scale'), '2')
      assert.equal(params.get('use_absolute_bounds'), 'true')
    } finally {
      globalThis.fetch = original
      await close(server)
    }
  })

  it('reports a rate limit and stops when the import is cancelled', async () => {
    let calls = 0
    const server = createServer((_request, response) => {
      calls += 1
      response.writeHead(429, { 'retry-after': '30' })
      response.end('{"err":"rate limit"}')
    })
    await listen(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      url.protocol = 'http:'
      url.hostname = '127.0.0.1'
      url.port = String(address.port)
      return fetch(url, init)
    }
    const controller = new AbortController()
    let notices = 0
    try {
      await assert.rejects(
        () =>
          withFigmaRequestContext({ signal: controller.signal, onRateLimit: () => {
            notices += 1
            controller.abort()
          } }, () => renderNodeImages('AbCdEf123456', ['1:2'], 'token', fetchImpl)),
        (error: unknown) => error instanceof Error && error.name === 'AbortError'
      )
      assert.equal(notices, 1)
      assert.equal(calls, 1)
    } finally {
      await close(server)
    }
  })

  it('asks Figma for SVG when that format is requested', async () => {
    let requestUrl = ''
    const server = createServer((request, response) => {
      requestUrl = request.url ?? ''
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ images: { '1:2': 'https://cdn.example/a.svg' } }))
    })
    await listen(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      url.protocol = 'http:'
      url.hostname = '127.0.0.1'
      url.port = String(address.port)
      return fetch(url, init)
    }
    try {
      const images = await renderNodeImages('AbCdEf123456', ['1:2'], 'token', fetchImpl, 'svg')
      assert.equal(images.get('1:2'), 'https://cdn.example/a.svg')
      assert.equal(new URL(requestUrl, 'http://127.0.0.1').searchParams.get('format'), 'svg')
    } finally {
      await close(server)
    }
  })

  it('keeps the other nodes when one render is too large', async () => {
    const server = createServer((request, response) => {
      const ids = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('ids')?.split(',').map((id) => decodeURIComponent(id)) ?? []
      if (ids.length > 1 || ids[0] === '9:1') {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end('{"err":"Render timeout, try requesting fewer or smaller images"}')
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ images: { [ids[0] ?? '']: 'https://cdn.example/frame.png' } }))
    })
    await listen(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      url.protocol = 'http:'
      url.hostname = '127.0.0.1'
      url.port = String(address.port)
      return fetch(url, init)
    }
    try {
      const images = await renderNodeImages('AbCdEf123456', ['9:1', '9:2'], 'token', fetchImpl)
      assert.equal(images.get('9:1'), null)
      assert.equal(images.get('9:2'), 'https://cdn.example/frame.png')
    } finally {
      await close(server)
    }
  })

  it('reports an unauthorized token', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end('{"err":"invalid token"}')
    })
    await listen(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server port')

    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      url.protocol = 'http:'
      url.hostname = '127.0.0.1'
      url.port = String(address.port)
      return fetch(url)
    }

    await assert.rejects(() => renderNodeImages('AbCdEf123456', ['1:2'], 'bad', fetchImpl), FigmaApiError)
    await close(server)
  })
})

function listen(server: Server & { requestsToken?: string }): Promise<void> {
  server.on('request', (request) => {
    server.requestsToken = request.headers['x-figma-token']?.toString()
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}
