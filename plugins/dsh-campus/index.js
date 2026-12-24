import { connection, request } from "./gateway.js"
import { operations } from "./operations.js"

export const name = "dsh-campus"
export const inject = ["tools", "userQuestions"]

const cancelled = { status: "cancelled", message: "操作已取消，未发送请求。" }
const prompts = {
  room_id: "哪栋楼的哪间教室（或希望的区域）", seat_id: "具体座位",
  date: "预约日期", start_at: "开始日期和时间", end_at: "结束日期和时间",
  category: "报修分类", reservation_id: "要取消的座位预约",
  application_id: "要撤回的教室申请", order_id: "要取消的工单",
}

// 允许模型省略缺失字段，由插件生成追问，避免为了通过工具校验而猜测。
function parameters(fields) {
  const properties = {}
  for (const [key, field] of Object.entries(fields)) {
    properties[key] = {
      type: field.type, description: (field.optional ? "可选，" : "必填，") + field.label,
      ...(field.enum && { enum: field.enum }),
    }
  }
  return { type: "object", properties, additionalProperties: false }
}

function check(operation, input) {
  const args = {}
  const missing = []
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !Object.hasOwn(operation.fields, k))) {
    return { error: "工具参数不受支持，请按工具说明核对字段。" }
  }
  for (const [key, field] of Object.entries(operation.fields)) {
    if (!Object.hasOwn(input, key) && field.optional) continue
    const value = typeof input[key] === "string" ? input[key].trim() : input[key]
    if (field.valid(value)) args[key] = value
    else missing.push(prompts[key] ?? field.label)
  }
  if (operation === operations.campus_search_seats && !args.building && !args.room_id) {
    missing.push("楼宇或具体教室")
  }
  if (args.start_hour >= args.end_hour ||
      (args.start_at && args.end_at && Date.parse(args.start_at) >= Date.parse(args.end_at))) {
    missing.push("有效时段（结束须晚于开始）")
  }
  if (missing.length) return { question: `请补充或核对${missing.join("、")}。` }
  return { args }
}

async function clarify(question, ctx, exec) {
  const prompt = { status: "needs_input", question, message: "请追问用户，未发送请求。不要猜测缺失信息。" }
  if (!exec.agent) return prompt
  try {
    const { answers } = await ctx.userQuestions.ask({
      agent: exec.agent, signal: exec.signal, questions: [{ id: "campus_input", question }],
    })
    const reply = answers.find(item => item.id === "campus_input")?.custom?.trim()
    if (!reply || exec.signal?.aborted) return cancelled
    return { status: "clarified", reply, message: "本次未发送请求。根据补充内容重新核对参数，仍有歧义时继续追问。" }
  } catch {
    return exec.signal?.aborted ? cancelled : prompt
  }
}

async function approved(ctx, exec, operation, args, origin) {
  if (!exec.agent) return false
  const approve = "确认提交"
  const reject = "取消"
  // DSH 用 Markdown 呈现详情。固定行首标签并禁止字段换行，确保内容按原文显示。
  const lines = Object.entries(args).map(([key, value]) =>
    `${operation.fields[key].label.split("（")[0]}　${value}`)
  const question = {
    id: "campus_submit", question: `是否执行「${operation.title}」？`,
    detail: ["```text", "网关　" + origin, ...lines, "```"].join("\n"),
    options: [{ label: reject }, { label: approve }], intent: { kind: "approval", approve, reject },
  }
  try {
    const { answers } = await ctx.userQuestions.ask({
      agent: exec.agent, signal: exec.signal, questions: [question],
    })
    const [answer] = answers
    return !exec.signal?.aborted && answers.length === 1 && answer.id === question.id &&
      answer.custom === undefined && Array.isArray(answer.selected) &&
      answer.selected.length === 1 && answer.selected[0] === approve
  } catch {
    return false
  }
}

export function createTools(ctx, env = process.env) {
  return Object.entries(operations).map(([name, op]) => ({
    name, host: "independent", parameters: parameters(op.fields),
    description: op.title + "。按北京时间理解时间。意图、地点或编号不明确时先追问，不猜测，不索取 JWT。" +
      (op.write ? "仅在用户明确要求操作时调用，须由本人逐次确认，结果未知时禁止重试。" : ""),
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
    },
    async execute(input, exec) {
      if (exec.signal?.aborted) return cancelled
      const { args, question, error } = check(op, input)
      if (error) return { status: "error", message: error }
      if (question) return clarify(question, ctx, exec)
      const config = await connection(env)
      if (!config) return { status: "configuration_error", message: "请在本地检查网关地址和用户 JWT 文件。不要将凭证发到对话中。" }
      if (exec.signal?.aborted) return cancelled
      if (op.write && !await approved(ctx, exec, op, args, config.origin)) return cancelled
      return request(op, args, config, exec.signal)
    },
  }))
}

export function apply(ctx) {
  for (const tool of createTools(ctx)) ctx.tools.register(tool)
}
