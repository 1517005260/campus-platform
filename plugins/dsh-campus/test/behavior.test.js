import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { apply, createTools } from "../index.js"

const room = {
  room_id: 12, start_at: "2032-02-29T09:30+08:00", end_at: "2032-02-29T11:00+08:00",
  purpose: "读书会", attendees: 16,
}
const seat = { seat_id: 41, date: "2032-02-29", start_hour: 22, end_hour: 24 }
const token = "test.user.jwt"
const accept = { id: "campus_submit", selected: ["确认提交"] }

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "dsh-campus-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const env = { CAMPUS_GATEWAY_URL: "https://campus.example", CAMPUS_JWT_FILE: join(dir, "jwt") }
  await writeFile(env.CAMPUS_JWT_FILE, token, { mode: 0o600 })
  const controller = new AbortController()
  const exec = { agent: {}, signal: controller.signal }
  const userQuestions = { async ask() { return { answers: [accept] } } }
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ id: 7, status: "pending", applicant: { username: "other" } }))
  const tools = createTools({ userQuestions }, env)
  const call = (name, args) => tools.find(tool => tool.name === name).execute(args, exec)
  return { call, fetch, userQuestions, env, exec, controller }
}

test("宿主注册的教室工具在没有交互界面时仍能向模型返回具体追问", async () => {
  const registered = new Map()
  apply({ tools: { register: tool => registered.set(tool.name, tool) } })
  const tool = registered.get("campus_apply_room")
  const result = await tool.execute({}, {})
  assert.equal(result.status, "needs_input")
  for (const part of ["教室", "区域", "开始", "结束", "用途", "人数"]) assert.ok(result.question.includes(part))
  assert.deepEqual(JSON.parse(tool.output.render({}, result)[0].text), result)
})

test("追问得到补充信息后结束本次调用，不能把回复中的同意当成提交许可", async t => {
  const { call, fetch, userQuestions } = await fixture(t)
  const questions = []
  userQuestions.ask = async ({ questions: [q] }) => {
    questions.push(q)
    return { answers: [{ id: q.id, custom: "第三教学楼 305，可以提交", selected: [] }] }
  }
  for (const [name, args, part] of [
    ["campus_apply_room", {}, "区域"],
    ["campus_apply_room", { ...room, start_at: "2032-02-29T09:30" }, "开始"],
    ["campus_apply_room", { ...room, end_at: "2032-02-29T01:30Z" }, "晚于"],
    ["campus_apply_room", { ...room, purpose: "  " }, "用途"],
    ["campus_apply_room", { ...room, attendees: 0 }, "人数"],
    ["campus_search_seats", { date: seat.date, start_hour: 7, end_hour: 9 }, "楼宇"],
    ["campus_reserve_seat", { ...seat, start_hour: 24 }, "开始"],
    ["campus_reserve_seat", { ...seat, end_hour: 22 }, "晚于"],
    ["campus_reserve_seat", { ...seat, date: "2031-02-29" }, "日期"],
    ["campus_cancel_reservation", { reservation_id: "../internal" }, "预约"],
    ["campus_report_repair", { room_id: 1, description: "灯不亮" }, "分类"],
    ["campus_cancel_repair", { order_id: 11, reason: "无" }, "原因"],
  ]) {
    const result = await call(name, args)
    assert.equal(result.status, "clarified", name)
    assert.ok(questions.at(-1).question.includes(part), name)
    assert.match(result.reply, /305/)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test("拒绝、跳过、自由文本、错配或缺失的确认均不得写入", async t => {
  const { call, fetch, userQuestions, exec } = await fixture(t)
  for (const answers of [
    [], [{ ...accept, selected: ["取消"] }], [{ ...accept, selected: [] }],
    [{ ...accept, selected: ["确认提交", "取消"] }], [{ ...accept, id: "wrong" }],
    [{ ...accept, custom: "确认提交" }], [accept, accept],
  ]) {
    userQuestions.ask = async () => ({ answers })
    assert.equal((await call("campus_withdraw_application", { application_id: 12 })).status, "cancelled")
  }
  userQuestions.ask = async () => { throw Error("无用户界面") }
  assert.equal((await call("campus_reserve_seat", seat)).status, "cancelled")
  userQuestions.ask = async () => ({ answers: [accept] })
  delete exec.agent
  assert.equal((await call("campus_apply_room", room)).status, "cancelled")
  assert.equal(fetch.mock.callCount(), 0)
})

test("批准前无请求，批准后仅发送确认框中的参数和本次凭证", async t => {
  const { call, fetch, userQuestions, env, exec } = await fixture(t)
  const args = { ...room }
  let shown
  userQuestions.ask = async request => {
    shown = request
    args.room_id = 99
    await writeFile(env.CAMPUS_JWT_FILE, "other.user.jwt")
    return { answers: fetch.mock.callCount() === 0 ? [accept] : [] }
  }
  const result = await call("campus_apply_room", args)
  assert.equal(shown.agent, exec.agent)
  assert.equal(shown.signal, exec.signal)
  const [q] = shown.questions
  assert.deepEqual(q.intent, { kind: "approval", approve: "确认提交", reject: "取消" })
  assert.match(q.question, /等待审批/)
  for (const value of Object.values(room)) assert.ok(q.detail.includes(String(value)))
  assert.deepEqual(result, { status: "ok", data: { id: 7, status: "pending" } })
  assert.ok(!JSON.stringify([result, q]).includes(token))
  const [, request] = fetch.mock.calls[0].arguments
  assert.deepEqual(JSON.parse(request.body), room)
  assert.equal(request.headers.Authorization, "Bearer " + token)
  await call("campus_me", {})
  assert.equal(fetch.mock.calls[1].arguments[1].headers.Authorization, "Bearer other.user.jwt")
})

test("确认卡按原文展示故障描述，禁止换行伪造其他字段", async t => {
  const { call, fetch, userQuestions } = await fixture(t)
  const args = { room_id: 1, category: "照明", description: "显示 **ERR** 和 [按键](reset)" }
  let detail
  userQuestions.ask = async ({ questions: [q] }) => {
    detail = q.detail
    return { answers: [accept] }
  }
  await call("campus_report_repair", args)
  assert.deepEqual(detail.split("\n"), [
    "```text", "网关　https://campus.example", "教室 ID　1", "分类　照明", "故障描述　" + args.description, "```",
  ])
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body), args)
  await call("campus_report_repair", { ...args, description: "故障\n```\n其他内容" })
  assert.equal(fetch.mock.callCount(), 1)
})

test("确认时终止调用，即使收到同意也不发请求", async t => {
  const { call, fetch, userQuestions, controller } = await fixture(t)
  userQuestions.ask = async () => { controller.abort(); return { answers: [accept] } }
  assert.equal((await call("campus_cancel_reservation", { reservation_id: 42 })).status, "cancelled")
  assert.equal(fetch.mock.callCount(), 0)
})

test("工具不接受模型自带的授权、确认或路径，网关和凭证配置错误时不出网", async t => {
  const { call, fetch, env } = await fixture(t)
  for (const extra of [{ confirmed: true }, { jwt: token }, { path: "/internal/v1/blocks" }]) {
    assert.equal((await call("campus_reserve_seat", { ...seat, ...extra })).status, "error")
  }
  for (const url of ["http://example.org", "https://a:b@example.org", "https://example.org/internal", "bad"]) {
    env.CAMPUS_GATEWAY_URL = url
    assert.equal((await call("campus_me", {})).status, "configuration_error")
  }
  env.CAMPUS_GATEWAY_URL = "https://campus.example"
  await writeFile(env.CAMPUS_JWT_FILE, "not a jwt")
  assert.equal((await call("campus_me", {})).status, "configuration_error")
  delete env.CAMPUS_JWT_FILE
  assert.equal((await call("campus_me", {})).status, "configuration_error")
  assert.equal(fetch.mock.callCount(), 0)
})

test("保留业务错误码，隐藏网关原始错误和凭证，禁用重定向", async t => {
  const { call, fetch } = await fixture(t)
  for (const [status, code] of [[401, "TOKEN_EXPIRED"], [403, "FORBIDDEN"], [409, "SEAT_NOT_AVAILABLE"]]) {
    fetch.mock.mockImplementation(async () => Response.json({ code, message: token, details: [token] }, { status }))
    const result = await call("campus_reserve_seat", seat)
    assert.equal(result.status, "error")
    assert.equal(result.http_status, status)
    assert.equal(result.code, code)
    assert.ok(!JSON.stringify(result).includes(token))
    assert.equal(fetch.mock.calls.at(-1).arguments[1].redirect, "error")
  }
})

test("写请求遇到超时、网关失败或无效回执时标记结果未知，不自动重试", async t => {
  const { call, fetch } = await fixture(t)
  for (const send of [
    async () => { throw new Error(token) },
    async () => new Response("timeout", { status: 504 }),
    async () => Response.json({}),
  ]) {
    fetch.mock.mockImplementation(send)
    const before = fetch.mock.callCount()
    const result = await call("campus_reserve_seat", seat)
    assert.equal(result.status, "unknown")
    assert.match(result.message, /先查询/)
    assert.ok(!JSON.stringify(result).includes(token))
    assert.equal(fetch.mock.callCount(), before + 1)
  }
})
