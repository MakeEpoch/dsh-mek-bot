// Test-only OneBot adapter for the installed WechatPad. Bind to loopback only.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const [folder, port] = process.argv.slice(2)
const home = resolve(folder)
if (!home.split('/').at(-1).startsWith('.dsh-test-') || !/^\d+$/.test(port) || port === '3080')
  throw new Error('Use an isolated DSH directory and a test port')
const require = createRequire(join(home, 'profiles/web/package.json'))
const { WebSocketServer } = require('ws')
const clients = new WebSocketServer({ noServer: true })
let next = 0
const server = createServer(async (req, res) => {
  if (req.method !== 'POST') { res.writeHead(405).end(); return }
  if (req.url === '/fixture-inbound' && req.method === 'POST') {
    if (!clients.clients.size) { res.writeHead(503).end(); return }
    const id = String(++next)
    for (const socket of clients.clients) socket.send(JSON.stringify({
      id, type: 'message', detail_type: 'private', sub_type: '', time: Date.now() / 1000,
      self: { platform: 'wechat', user_id: 'fixture-pad' }, user_id: 'fixture-peer-' + id,
      message_id: id, message: [{ type: 'text', data: { text: 'Shared transport fixture' } }],
    }))
    res.end('ok')
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  const data = body.action === 'get_self_info' ? { user_id: 'fixture-pad', user_name: 'Fixture' }
    : body.action === 'get_status' ? { good: true, bots: [{ self: body.self, online: true }] }
    : { message_id: '100', time: Date.now() / 1000 }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ status: 'ok', retcode: 0, data, message: '', echo: body.echo }))
})
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/' || req.headers.authorization !== 'Bearer fixture-only') { socket.destroy(); return }
  clients.handleUpgrade(req, socket, head, ws => {
    ws.send(JSON.stringify({ type: 'meta', detail_type: 'connect', id: 'fixture', time: 1, sub_type: '', version: { impl: 'fixture', version: '1', onebot_version: '12' } }))
    ws.on('error', () => {})
  })
})
server.listen(Number(port), '127.0.0.1')
