// 使用插件实际注册入口。全程只读，不输出身份、令牌或业务数据。
import { apply } from "./index.js"

const tools = new Map()
apply({ tools: { register: tool => tools.set(tool.name, tool) } })
async function call(name, args = {}) {
  const result = await tools.get(name).execute(args, { signal: AbortSignal.timeout(12_000) })
  if (result.status !== "ok") throw Error(result.message ?? name + " 调用失败")
  return result.data
}

const user = await call("campus_me")
if (!Number.isSafeInteger(user.id) || !user.name) throw Error("当前用户接口返回格式不符合预期")
const rooms = await call("campus_rooms", { size: 1 })
if (!Number.isSafeInteger(rooms.total)) throw Error("教室查询未返回总数")
const incomplete = await tools.get("campus_apply_room").execute({}, {})
if (incomplete.status !== "needs_input") throw Error("缺参时没有追问")
console.log("校园插件自检通过：身份、教室查询和缺参追问。未提交业务数据。")
