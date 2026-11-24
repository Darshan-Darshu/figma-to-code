import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { describe, it } from 'node:test'
import { FigmaApiError, renderNodeImages } from './client.ts'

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
