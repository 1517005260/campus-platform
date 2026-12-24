import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { remoteScript, verifyTunnel } from "../desktop/launch.mjs"

async function remote(t) {
  const cwd = await mkdtemp(join(tmpdir(), "campus-launch-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  return async (settings, ...args) => {
    await writeFile(join(cwd, ".env"), settings + "\nDEMO_PASSWORD='demo-only'\n")
    return new Promise((resolve, reject) => {
      const child = execFile(process.platform === "win32" ? "python" : "python3",
        ["-c", remoteScript, ...args], { cwd, timeout: 5000 },
        (error, stdout) => error ? reject(error) : resolve(stdout.trim()))
      child.stdin.end()
    })
  }
}

test("两种部署均读取实际测试端口，缺失、重复、越界和生产配置均失败", async t => {
  const run = await remote(t)
  for (const port of ["8000", "18000"]) {
    assert.equal(await run("DEPLOY_ENV=test\nGATEWAY_PORT=" + port), port)
  }
  for (const invalid of ["DEPLOY_ENV=prod\nGATEWAY_PORT=8000", "DEPLOY_ENV=test",
    "DEPLOY_ENV=test\nGATEWAY_PORT=8000\nGATEWAY_PORT=18000", "DEPLOY_ENV=test\nGATEWAY_PORT=65536"]) {
    await assert.rejects(run(invalid), { code: 1 })
  }
})

test("登录前和隧道建立后均核验真实环境，端口漂移和非测试环境禁止登录", async t => {
  let env = "prod"
  const requests = []
  const server = createServer(async (req, res) => {
    requests.push(req.method + " " + req.url)
    let body = ""
    for await (const chunk of req) body += chunk
    if (req.url === "/ops/common/version") return res.end(JSON.stringify({ env }))
    assert.deepEqual(JSON.parse(body), { username: "student", password: "demo-only" })
    res.end(JSON.stringify({ user: { username: "student" }, access_token: "demo.test.token" }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server.close())
  const run = await remote(t)
  const port = String(server.address().port)
  const config = "DEPLOY_ENV=test\nGATEWAY_PORT=" + port
  const origin = "http://127.0.0.1:" + port
  await assert.rejects(run(config, "1"), { code: 1 })
  assert.deepEqual(requests, [])
  await assert.rejects(run(config, port), { code: 1 })
  await assert.rejects(verifyTunnel(origin), /测试环境/)
  assert.deepEqual(requests, ["GET /ops/common/version", "GET /ops/common/version"])
  env = "test"
  assert.equal(await run(config, port), "demo.test.token")
  await verifyTunnel(origin)
  assert.deepEqual(requests.slice(2), ["GET /ops/common/version", "POST /api/v1/auth/login", "GET /ops/common/version"])
})
