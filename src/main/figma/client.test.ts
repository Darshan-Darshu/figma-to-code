import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { describe, it } from 'node:test'
import { FigmaApiError, renderNodeImages, withFigmaRequestContext } from './client.ts'

describe('renderNodeImages', { concurrency: 1 }, () => {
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
