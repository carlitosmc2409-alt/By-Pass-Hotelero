const http = require('http')
const fs = require('fs')
const path = require('path')

const INDEX_PATH = path.join(__dirname, 'index.html')

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ')

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=()',
})

function loadIndexHtml(filePath = INDEX_PATH) {
  try {
    return fs.readFileSync(filePath)
  } catch (err) {
    console.error(`Error cargando ${filePath}:`, err.message)
    return null
  }
}

function sendResponse(res, statusCode, extraHeaders, body, method) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    ...extraHeaders,
    'Content-Length': payload.length,
  })
  if (method === 'HEAD') {
    res.end()
    return
  }
  res.end(payload)
}

function sendJson(res, statusCode, payload, method, extraHeaders = {}) {
  sendResponse(
    res,
    statusCode,
    {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
    JSON.stringify(payload),
    method
  )
}

function createDoorScannerServer(options = {}) {
  const indexPath = options.indexPath || INDEX_PATH
  const cachedIndexHtml = loadIndexHtml(indexPath)

  return http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase()

    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(
        res,
        405,
        {
          error: 'Method Not Allowed',
          message: 'Solo se permiten métodos GET y HEAD',
        },
        method,
        { Allow: 'GET, HEAD' }
      )
      return
    }

    let pathname
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    } catch {
      sendJson(
        res,
        400,
        {
          error: 'Bad Request',
          message: 'URL inválida',
        },
        method
      )
      return
    }

    if (pathname === '/health') {
      sendJson(res, 200, { status: 'ok', service: 'door_scanner' }, method)
      return
    }

    if (pathname === '/' || pathname === '/index.html') {
      if (!cachedIndexHtml) {
        sendJson(
          res,
          500,
          {
            error: 'Internal Server Error',
            message: 'Error cargando terminal QR',
          },
          method
        )
        return
      }

      sendResponse(
        res,
        200,
        {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
        cachedIndexHtml,
        method
      )
      return
    }

    sendJson(
      res,
      404,
      {
        error: 'Not Found',
        message: 'Ruta no encontrada',
      },
      method
    )
  })
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8083)
  const host = process.env.DOOR_SCANNER_HOST || '127.0.0.1'
  const server = createDoorScannerServer()

  server.listen(port, host, () => {
    console.log(`🚪 Simulador Lector QR de Puerta activo en http://${host}:${port}`)
  })
}

module.exports = {
  createDoorScannerServer,
  SECURITY_HEADERS,
}
