import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createTools } from '../index.js'

const page = { page: 2, size: 7 }
const slot = { date: '2032-05-10', start_hour: 9, end_hour: 11 }
const application = {
  room_id: 42, start_at: '2032-05-10T09:00:00+08:00', end_at: '2032-05-10T10:30:00+08:00',
  purpose: '班级读书会', attendees: 15,
}
const repair = { room_id: 42, seat_id: 63, category: '照明', description: '座位上方灯管闪烁' }
const room = { id: 42, building: '第三教学楼', name: 'H3106', capacity: 30, status: 'enabled' }
const empty = { ...page, items: [], total: 0 }
const cases = [
  ['campus_me', 'GET', '/auth/me', {}, { id: 7, name: '小明', perms: ['seat:reserve', 'room:apply', 'repair:report'] }],
  ['campus_rooms', 'GET', '/seat/rooms', {
    ...page, building: room.building, type: 'classroom', is_study_room: false, is_whole_bookable: true,
  }, empty],
  ['campus_room', 'GET', '/seat/rooms/{room_id}', { room_id: 42 }, { ...room, seats: [{ id: 63, code: 'A-01' }] }],
  ['campus_search_seats', 'GET', '/seat/seats/search', {
    ...page, ...slot, building: room.building, room_id: 42, outlet: 'rail',
  }, empty],
  ['campus_reserve_seat', 'POST', '/seat/reservations', { ...slot, seat_id: 63 }, { id: 81, status: 'booked' }],
  ['campus_my_reservations', 'GET', '/seat/reservations/mine', { ...page, status: 'checked_in' }, empty],
  ['campus_cancel_reservation', 'POST', '/seat/reservations/{reservation_id}/cancel',
    { reservation_id: 81 }, { id: 81, status: 'cancelled' }],
  ['campus_apply_room', 'POST', '/room/applications', application, { id: 82, status: 'pending' }],
  ['campus_my_applications', 'GET', '/room/applications/mine', { ...page, status: 'approved' }, empty],
  ['campus_withdraw_application', 'POST', '/room/applications/{application_id}/withdraw',
    { application_id: 82 }, { id: 82, status: 'withdrawn' }],
  ['campus_repair_categories', 'GET', '/repair/settings', {}, { categories: ['照明', '空调'] }],
  ['campus_report_repair', 'POST', '/repair/orders', repair, { id: 83, status: 'submitted' }],
  ['campus_my_repairs', 'GET', '/repair/orders/mine', { ...page, status: 'in_progress' }, empty],
  ['campus_cancel_repair', 'POST', '/repair/orders/{order_id}/cancel',
    { order_id: 83, reason: '故障已排除' }, { id: 83, status: 'cancelled' }],
]

test('DSH 工具通过网关发送符合公开契约的请求', async (t) => {
  const specs = {}
  for (const [prefix, file] of Object.entries({ auth: 'common', seat: 'm1-seat', room: 'm2-room', repair: 'm3-repair' })) {
    const url = new URL(`../../../contracts/openapi/${file}.json`, import.meta.url)
    specs[prefix] = JSON.parse(await readFile(url, 'utf8'))
  }
  const dir = await mkdtemp(join(tmpdir(), 'dsh-campus-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tokenFile = join(dir, 'jwt')
  await writeFile(tokenFile, 'fake.token.local', { mode: 0o600 })
  let reply
  const requests = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    let raw = ''
    for await (const chunk of req.setEncoding('utf8')) raw += chunk
    requests.push({ method: req.method, path: url.pathname, query: [...url.searchParams].sort(),
      auth: req.headers.authorization, raw })
    res.writeHead(reply.status, { 'Content-Type': 'application/json', Connection: 'close' })
    res.end(JSON.stringify(reply.data))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const ctx = { userQuestions: { ask: async ({ questions: [q] }) => ({
    answers: [{ id: q.id, selected: ['确认提交'] }],
  }) } }
  const tools = createTools(ctx, {
    CAMPUS_GATEWAY_URL: `http://127.0.0.1:${server.address().port}`,
    CAMPUS_JWT_FILE: tokenFile,
  })
  assert.deepEqual(tools.map((tool) => tool.name).sort(), cases.map(([name]) => name).sort())

  for (const [name, method, route, args, data] of cases) {
    await t.test(name, async () => {
      const tool = tools.find((item) => item.name === name)
      const spec = specs[route.split('/')[1]]
      const path = '/api/v1' + route
      const op = spec.paths[path][method.toLowerCase()]
      assert.ok(op.summary.trim())
      const params = op.parameters ?? []
      const ref = op.requestBody?.content['application/json'].schema.$ref
      const schema = ref && spec.components.schemas[ref.split('/').pop()]
      const required = params.filter((p) => p.required).map((p) => p.name)
      for (const field of [...required, ...(schema?.required ?? [])]) assert.ok(Object.hasOwn(args, field), field)
      const fields = [...params.map((p) => p.name), ...Object.keys(schema?.properties ?? {})]
      for (const field of Object.keys(args)) assert.ok(fields.includes(field), field)
      assert.deepEqual(Object.keys(tool.parameters.properties).sort(), Object.keys(args).sort())

      const query = params.filter((p) => p.in === 'query' && p.name in args)
        .map((p) => [p.name, String(args[p.name])]).sort()
      const body = schema && Object.fromEntries(Object.entries(args).filter(([k]) => k in schema.properties))
      reply = { status: op.responses[201] ? 201 : 200, data }
      requests.length = 0
      const result = await tool.execute({ ...args }, { agent: {}, signal: new AbortController().signal })
      assert.equal(result.status, 'ok')
      if (method === 'POST') assert.deepEqual(result.data, data)
      assert.equal(requests.length, 1)
      const { raw, ...actual } = requests[0]
      assert.deepEqual(actual, { method, path: path.replace(/\{(\w+)\}/g, (_, key) => args[key]),
        query, auth: 'Bearer fake.token.local' })
      assert.deepEqual(raw ? JSON.parse(raw) : undefined, body)
    })
  }
})
