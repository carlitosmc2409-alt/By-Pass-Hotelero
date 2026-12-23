const { test, describe, before, after } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')

const { createDoorScannerServer, SECURITY_HEADERS } = require(
  path.resolve(__dirname, '..', '..', 'door_scanner', 'server.js')
)

function request(port, method, targetPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: targetPath,
        method,
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

function assertSecurityHeaders(headers) {
  for (const [headerName, expectedValue] of Object.entries(SECURITY_HEADERS)) {
    assert.strictEqual(
      headers[headerName.toLowerCase()],
      expectedValue,
      `Header ${headerName} no coincide`
    )
  }
  assert.ok(headers['content-security-policy'].includes("'unsafe-inline'"))
  assert.ok(headers['content-security-policy'].includes('https:'))
  assert.ok(headers['content-security-policy'].includes('http://localhost:*'))
  assert.strictEqual(headers['x-frame-options'], 'DENY')
  assert.strictEqual(headers['x-content-type-options'], 'nosniff')
  assert.strictEqual(headers['referrer-policy'], 'no-referrer')
  assert.strictEqual(headers['permissions-policy'], 'camera=(self), microphone=()')
}

describe('Wave 4: Door Scanner Server Hardening', () => {
  let server
  let port

  before(async () => {
    server = createDoorScannerServer()
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port
        resolve()
      })
    })
  })

  after(async () => {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  })

  test('GET / devuelve 200, HTML y todos los headers de seguridad', async () => {
    const res = await request(port, 'GET', '/')
    assert.strictEqual(res.statusCode, 200)
    assert.match(res.headers['content-type'] || '', /^text\/html; charset=utf-8$/i)
    assertSecurityHeaders(res.headers)
    assert.match(res.body, /<!DOCTYPE html>/i)
    assert.match(res.body, /StayPass IoT/i)
  })

  test('GET /index.html devuelve 200 y HTML cacheado', async () => {
    const res = await request(port, 'GET', '/index.html')
    assert.strictEqual(res.statusCode, 200)
    assert.match(res.headers['content-type'] || '', /^text\/html; charset=utf-8$/i)
    assertSecurityHeaders(res.headers)
    assert.match(res.body, /<!DOCTYPE html>/i)
  })

  test('GET /health devuelve 200 JSON con headers de seguridad', async () => {
    const res = await request(port, 'GET', '/health')
    assert.strictEqual(res.statusCode, 200)
    assert.match(res.headers['content-type'] || '', /^application\/json/i)
    assertSecurityHeaders(res.headers)
    assert.deepStrictEqual(JSON.parse(res.body), {
      status: 'ok',
      service: 'door_scanner',
    })
  })

  test('HEAD / devuelve 200 con cuerpo vacío y headers de seguridad', async () => {
    const res = await request(port, 'HEAD', '/')
    assert.strictEqual(res.statusCode, 200)
    assert.match(res.headers['content-type'] || '', /^text\/html; charset=utf-8$/i)
    assertSecurityHeaders(res.headers)
    assert.ok(Number(res.headers['content-length']) > 0)
    assert.strictEqual(res.body, '')
  })

  test('GET /unknown-path devuelve 404 JSON con headers de seguridad', async () => {
    const res = await request(port, 'GET', '/unknown-path')
    assert.strictEqual(res.statusCode, 404)
    assert.match(res.headers['content-type'] || '', /^application\/json/i)
    assertSecurityHeaders(res.headers)
    const json = JSON.parse(res.body)
    assert.strictEqual(json.error, 'Not Found')
  })

  test('POST / y DELETE /anything devuelven 405 con Allow: GET, HEAD', async () => {
    for (const [method, targetPath] of [
      ['POST', '/'],
      ['DELETE', '/anything'],
    ]) {
      const res = await request(port, method, targetPath)
      assert.strictEqual(res.statusCode, 405, `${method} ${targetPath} debería responder 405`)
      assert.strictEqual(res.headers.allow, 'GET, HEAD')
      assert.match(res.headers['content-type'] || '', /^application\/json/i)
      assertSecurityHeaders(res.headers)
      const json = JSON.parse(res.body)
      assert.strictEqual(json.error, 'Method Not Allowed')
    }
  })

  test('Si index.html no existe, responde 500 JSON sin caer el proceso', async () => {
    const brokenServer = createDoorScannerServer({
      indexPath: path.join(__dirname, 'does-not-exist-door-scanner.html'),
    })
    let brokenPort
    await new Promise((resolve, reject) => {
      brokenServer.once('error', reject)
      brokenServer.listen(0, '127.0.0.1', () => {
        brokenPort = brokenServer.address().port
        resolve()
      })
    })
    try {
      const res = await request(brokenPort, 'GET', '/')
      assert.strictEqual(res.statusCode, 500)
      assert.match(res.headers['content-type'] || '', /^application\/json/i)
      assertSecurityHeaders(res.headers)
    } finally {
      await new Promise((resolve) => brokenServer.close(resolve))
    }
  })
})
