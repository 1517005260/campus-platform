// Windows 测试机演示入口。只有启动器管理 SSH，DSH 插件仍然只使用网关和用户 JWT。
import { spawn, execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { createServer } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { pathToFileURL } from "node:url"

// 固定演示身份。密码留在 ECS，只通过本机网关换取 student 的短期 JWT。
// 首行交给启动器后保持 SSH 转发，启动器退出时管道 EOF 让远端进程退出。
const login = `cd /opt/campus/test && python3 -u -c '
import http.client, json, sys
from pathlib import Path
line = next(s for s in Path(".env").read_text().splitlines() if s.startswith("DEMO_PASSWORD="))
password = line.split("=", 1)[1].strip().strip(chr(39))
conn = http.client.HTTPConnection("127.0.0.1", 8000, timeout=10)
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
'`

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
  const port = await localPort()
  const ssh = spawn("ssh.exe", [
    "-F", "NUL", "-T", "-i", identity, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ForwardAgent=no",
    "-o", `UserKnownHostsFile="${knownHosts}"`, "-o", "GlobalKnownHostsFile=NUL",
    "-o", "StrictHostKeyChecking=yes", "-o", "HostKeyAlgorithms=ssh-ed25519", "-o", "UpdateHostKeys=no",
    "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30",
    "-L", `127.0.0.1:${port}:127.0.0.1:8000`, `deploy@${server}`, login,
  ], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] })
  const lines = createInterface({ input: ssh.stdout })
  const pipe = createServer()
  const lost = once(ssh, "close").then(() => { throw Error("测试隧道已关闭。请检查 SSH 和测试机登录状态后重新启动。") })
  try {
    const [jwt] = await Promise.race([once(lines, "line", { signal: AbortSignal.timeout(25000) }), lost])
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) throw Error("未取得有效的校园用户凭证。")
    const address = "\\\\.\\pipe\\campus-dsh-" + randomUUID()
    pipe.on("connection", socket => socket.on("error", () => socket.destroy()).end(jwt))
    pipe.listen(address)
    await once(pipe, "listening")
    const env = { ...process.env, CAMPUS_GATEWAY_URL: `http://127.0.0.1:${port}`, CAMPUS_JWT_FILE: address }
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

start(process.argv.includes("--check")).catch(error => {
  console.error("启动失败。", error.message)
  process.exitCode = 1
  if (process.stdin.isTTY && !process.argv.includes("--check")) {
    console.error("按回车关闭窗口。")
    process.stdin.once("data", () => process.exit(1))
  }
})
