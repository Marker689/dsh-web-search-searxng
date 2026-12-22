import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { apply } from '../index.js'

function withServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port })
    })
  })
}

function register(config) {
  let provider
  apply({ web: { registerSearchProvider(value) { provider = value } } }, config)
  return provider
}

test('reports itself unavailable without a baseURL', () => {
  const provider = register({})
  assert.equal(provider.id, 'searxng')
  assert.equal(provider.available(), false)
})

test('sends authHeader and maps a SearXNG JSON response', async () => {
  let seenAuth
  let seenQuery
  let seenFormat
  const { server, port } = await withServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    seenAuth = req.headers.authorization
    seenQuery = url.searchParams.get('q')
    seenFormat = url.searchParams.get('format')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      results: [
        { url: 'https://example.com/a', title: 'A', content: 'snippet A' },
        { url: 'https://example.com/b', title: 'B', content: 'snippet B' },
      ],
      answers: ['An answer'],
    }))
  })
  try {
    const provider = register({
      baseURL: `http://127.0.0.1:${port}`,
      authHeader: 'Basic dGVzdDp0ZXN0',
    })
    assert.equal(provider.available(), true)
    const result = await provider.search({ query: 'hello', maxResults: 5 })
    assert.equal(seenAuth, 'Basic dGVzdDp0ZXN0')
    assert.equal(seenQuery, 'hello')
    assert.equal(seenFormat, 'json')
    assert.equal(result.sources.length, 2)
    assert.equal(result.sources[0].url, 'https://example.com/a')
    assert.equal(result.sources[0].snippet, 'snippet A')
    assert.equal(result.content, 'An answer')
    assert.equal(result.truncated, false)
  } finally {
    server.close()
  }
})

test('surfaces a 401 with an auth hint', async () => {
  const { server, port } = await withServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'text/plain' })
    res.end('Unauthorized')
  })
  try {
    const provider = register({ baseURL: `http://127.0.0.1:${port}` })
    await assert.rejects(
      provider.search({ query: 'hello' }),
      error => error.code === 'WEB_PROVIDER_ERROR' && /HTTP 401/.test(error.message) && /authHeader/.test(error.message),
    )
  } finally {
    server.close()
  }
})
