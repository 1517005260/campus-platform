// Windows 测试机演示入口。只有启动器管理 SSH，DSH 插件仍然只使用网关和用户 JWT。
import { spawn, execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { createServer } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { pathToFileURL } from "node:url"

// 首次只读测试端口，供 SSH -L 使用。第二次核对配置未变及实际环境后才发送密码。
// scripts/deploy.sh 将环境配置和单引号包裹的密码写入同一份 .env。
export const remoteScript = `
import http.client, json, sys
from pathlib import Path

def setting(key):
    values = [s.split("=", 1)[1].strip() for s in lines if s.startswith(key + "=")]
    if len(values) != 1 or not values[0]:
        sys.exit("Invalid test setting: " + key)
    value = values[0]
    if value.startswith(chr(39)) and value.endswith(chr(39)):
        value = value[1:-1]
    return value

lines = Path(".env").read_text(encoding="utf8").splitlines()
port = setting("GATEWAY_PORT")
if setting("DEPLOY_ENV") != "test" or not port.isascii() or not port.isdigit() or not 1 <= int(port) <= 65535:
    sys.exit("Invalid campus test configuration")
if len(sys.argv) == 1:
    print(int(port))
    sys.exit(0)
if int(port) != int(sys.argv[1]):
    sys.exit("Test gateway port changed")

conn = http.client.HTTPConnection("127.0.0.1", int(port), timeout=10)
conn.request("GET", "/ops/common/version")
response = conn.getresponse()
if response.status != 200 or json.load(response).get("env") != "test":
    sys.exit("Not a campus test gateway")
password = setting("DEMO_PASSWORD")
conn.request("POST", "/api/v1/auth/login", json.dumps({"username": "student", "password": password}), {"Content-Type": "application/json"})
response = conn.getresponse()
if response.status != 200:
    sys.exit(1)
data = json.load(response)
if data["user"]["username"] != "student":
    sys.exit(1)
print(data["access_token"])
conn.close()
sys.stdin.read()
`
const remote = `cd /opt/campus/test && python3 -u -c '${remoteScript}'`

export async function verifyTunnel(origin) {
  const response = await fetch(origin + "/ops/common/version", {
    redirect: "error", signal: AbortSignal.timeout(10000),
  })
  if (response.status !== 200 || (await response.json())?.env !== "test") {
    throw Error("隧道未连接到校园测试环境，已停止启动。")
  }
}

async function localPort() {
  const socket = createServer().listen(0, "127.0.0.1")
  await once(socket, "listening")
  const { port } = socket.address()
  await new Promise(resolve => socket.close(resolve))
  return port
}

async function start(check) {
  const config = JSON.parse(await readFile(new URL("./launch.json", import.meta.url), "utf8"))
  const { desktop, dshHome, server, identity, knownHosts, plugin } = config
  if (!check) {
    const processes = execFileSync("tasklist.exe", ["/FI", "IMAGENAME eq DeepSeek Harness.exe", "/NH"], { windowsHide: true })
    if (/DeepSeek Harness\.exe/i.test(processes.toString())) {
      throw Error("请先从系统托盘完全退出 DeepSeek Harness，再使用校园入口。")
    }
  }
  const options = [
    "-F", "NUL", "-T", "-i", identity, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ForwardAgent=no",
    "-o", `UserKnownHostsFile="${knownHosts}"`, "-o", "GlobalKnownHostsFile=NUL",
    "-o", "StrictHostKeyChecking=yes", "-o", "HostKeyAlgorithms=ssh-ed25519", "-o", "UpdateHostKeys=no",
    "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30",
  ]
  const target = `deploy@${server}`
  const gateway = execFileSync("ssh.exe", [...options, target, remote], {
    windowsHide: true, encoding: "utf8", timeout: 25000,
  }).trim()
  if (!/^[1-9]\d{0,4}$/.test(gateway) || Number(gateway) > 65535) {
    throw Error("测试机未返回有效的网关端口。")
  }
  const port = await localPort()
  const ssh = spawn("ssh.exe", [
    ...options, "-L", `127.0.0.1:${port}:127.0.0.1:${gateway}`, target, `${remote} ${gateway}`,
  ], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] })
  const lines = createInterface({ input: ssh.stdout })
  const pipe = createServer()
  const lost = once(ssh, "close").then(() => { throw Error("测试隧道已关闭。请检查 SSH 和测试机登录状态后重新启动。") })
  try {
    const [jwt] = await Promise.race([once(lines, "line", { signal: AbortSignal.timeout(25000) }), lost])
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) throw Error("未取得有效的校园用户凭证。")
    const origin = `http://127.0.0.1:${port}`
    await Promise.race([verifyTunnel(origin), lost])
    const address = "\\\\.\\pipe\\campus-dsh-" + randomUUID()
    pipe.on("connection", socket => socket.on("error", () => socket.destroy()).end(jwt))
    pipe.listen(address)
    await once(pipe, "listening")
    const env = { ...process.env, CAMPUS_GATEWAY_URL: origin, CAMPUS_JWT_FILE: address }
    const tools = new Map()
    const { createTools } = await import(pathToFileURL(join(plugin, "index.js")).href)
    for (const tool of createTools({}, env)) tools.set(tool.name, tool)
    const call = (name, args = {}) => tools.get(name).execute(args, { signal: AbortSignal.timeout(12000) })
    const me = await call("campus_me")
    if (me.status !== "ok" || !me.data.id) throw Error(me.message || "校园网关验证失败。")
    console.log("校园测试网关连接成功，当前使用 student 演示账号。")
    if (check) {
      const missing = await call("campus_apply_room")
      if (missing.status !== "needs_input") throw Error("缺参检查失败。")
      console.log(missing.question)
      const rooms = await call("campus_rooms", { size: 1 })
      if (rooms.status !== "ok" || !Number.isInteger(rooms.data.total)) throw Error("教室查询失败。")
      console.log(`教室查询成功，共 ${rooms.data.total} 条记录，未提交申请。`)
      return
    }
    console.log("请保持此窗口运行，完全退出 DSH 后自动关闭隧道。")
    const app = spawn(desktop, [], { env: { ...env, DSH_HOME: dshHome }, stdio: "ignore" })
    const [code] = await Promise.race([once(app, "close"), lost])
    if (code !== 0) throw Error("DeepSeek Harness 非正常退出。")
  } finally {
    pipe.close()
    lines.close()
    ssh.stdin.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start(process.argv.includes("--check")).catch(error => {
    console.error("启动失败。", error.message)
    process.exitCode = 1
    if (process.stdin.isTTY && !process.argv.includes("--check")) {
      console.error("按回车关闭窗口。")
      process.stdin.once("data", () => process.exit(1))
    }
  })
}
