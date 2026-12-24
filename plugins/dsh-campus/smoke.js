// 手动联调时仅检查当前用户接口，不输出身份和令牌。
import { createTools } from "./index.js"

const me = createTools({}).find(tool => tool.name === "campus_me")
const result = await me.execute({}, { signal: AbortSignal.timeout(12_000) })
if (result.status === "ok" && Number.isSafeInteger(result.data.id) && result.data.name) {
  console.log("通过网关读取当前用户成功。")
} else {
  console.error(result.message ?? "当前用户接口返回格式不符合预期。")
  process.exitCode = 1
}
