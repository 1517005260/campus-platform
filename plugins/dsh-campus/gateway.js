import { readFile } from "node:fs/promises"
import { isAbsolute } from "node:path"

// 仅接受本机开发网关或 HTTPS 站点根地址。地址和用户凭证均由宿主提供。
export async function connection(env) {
  try {
    const url = new URL(env.CAMPUS_GATEWAY_URL)
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return
    if (url.username || url.password || url.href !== url.origin + "/") return
    if (!isAbsolute(env.CAMPUS_JWT_FILE)) return
    const jwt = (await readFile(env.CAMPUS_JWT_FILE, "utf8")).trim()
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) return
    return { origin: url.origin, jwt }
  } catch {
    // 配置错误或凭证暂时不可读。不要把本地路径或文件内容带进对话。
    return undefined
  }
}

function unavailable(write) {
  return write
    ? { status: "unknown", message: "未能确认提交结果。请先查询我的记录，切勿自动重试。" }
    : { status: "error", message: "网关未返回有效结果，请检查连接和网关地址。" }
}

const explanations = {
  401: "登录凭证无效或已过期，请在校园平台重新登录并在本地更新凭证。",
  403: "当前账号没有操作权限或不符合申请条件。",
  404: "记录不存在或当前用户不可见，请核对编号。",
  409: "当前状态与操作冲突，请刷新可用资源或我的记录。",
  422: "参数校验失败，请与用户核对后再操作。",
}

export async function request(operation, args, { origin, jwt }, signal) {
  const params = { ...args }
  const path = operation.path.replace(/\{(\w+)\}/g, (_, key) => {
    const value = params[key] // 路径参数均已验证为正整数
    delete params[key]
    return String(value)
  })
  const url = new URL("/api/v1" + path, origin)
  const headers = { Authorization: "Bearer " + jwt, Accept: "application/json" }
  let body
  if (!operation.write) {
    url.search = new URLSearchParams(params).toString()
  } else if (Object.keys(params).length) {
    headers["Content-Type"] = "application/json"
    body = JSON.stringify(params)
  }

  const timeout = AbortSignal.timeout(10_000)
  try {
    const response = await fetch(url, {
      method: operation.write ? "POST" : "GET", headers, body, redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status >= 500 || response.status === 408) {
      await response.body?.cancel()
      return unavailable(operation.write)
    }
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const error = { status: "error", http_status: response.status,
        message: explanations[response.status] ?? "请求未获接受，请核对参数和操作条件。" }
      if (typeof data?.code === "string" && /^[A-Z][A-Z_0-9]{0,63}$/.test(data.code)) error.code = data.code
      return error
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return unavailable(operation.write)
    const result = operation.result(data)
    if (!Object.keys(result).length || (operation.write && (!result.id || !result.status))) {
      return unavailable(operation.write)
    }
    return { status: "ok", data: result }
  } catch {
    return unavailable(operation.write)
  }
}
