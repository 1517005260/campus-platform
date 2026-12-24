// 只登记用户可以发起的业务操作。字段的说明同时用于工具参数和用户确认。
const integer = (label, min = 1, max = Number.MAX_SAFE_INTEGER) => ({
  label, type: "integer", valid: n => Number.isSafeInteger(n) && n >= min && n <= max,
})
const text = (label, min = 1, max = Infinity) => ({
  label, type: "string",
  valid: s => typeof s === "string" && [...s].length >= min && [...s].length <= max &&
    !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(s),
})
const optional = field => ({ ...field, optional: true })
const flag = label => optional({ label, type: "boolean", valid: v => typeof v === "boolean" })
const choice = (label, values) => optional({ ...text(label), enum: values, valid: v => values.includes(v) })

function validDate(s) {
  return typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
}

function timestamp(label) {
  return {
    ...text(`${label}（含日期和时区，例如 2027-03-01T09:30:00+08:00）`),
    valid: s => typeof s === "string" && validDate(s.slice(0, 10)) &&
      /^.{10}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.test(s) &&
      Number.isFinite(Date.parse(s)),
  }
}

const room = integer("教室 ID（先确认楼宇、区域和具体教室，再从 campus_rooms 取 id）")
const seat = integer("座位 ID（seat.id，与座位编号 code 不同）")
const building = optional(text("楼宇全名", 1, 50))
const hours = {
  date: { ...text("日期（YYYY-MM-DD）"), valid: validDate },
  start_hour: integer("开始整点（0–23）", 0, 23),
  end_hour: integer("结束整点（1–24，不含）", 1, 24),
}
const pagination = { page: optional(integer("页码（从 1 开始）")), size: optional(integer("每页条数（1–100）", 1, 100)) }
const history = values => ({ status: choice("按状态筛选", values), ...pagination })

// 仅把回答问题需要的数据交给模型，不带出人员详情、审批记录和工单时间线。
const pick = (...keys) => obj => Object.fromEntries(keys.filter(k => Object.hasOwn(obj, k)).map(k => [k, obj[k]]))
const roomInfo = pick("id", "building", "floor", "name", "type", "capacity", "status", "is_study_room", "is_whole_bookable")
const seatInfo = pick("id", "room_id", "code", "outlet", "status")
const reservation = pick("id", "seat_id", "room_id", "start_at", "end_at", "status")
const application = pick("id", "room_id", "room_name", "start_at", "end_at", "purpose", "attendees", "status", "current_level", "total_levels", "deadline_at")
const order = pick("id", "room_id", "seat_id", "category", "description", "status", "deadline_at")
const location = item => ({ room: roomInfo(item.room), seat: seatInfo(item.seat) })
const page = project => data => ({ ...pick("total", "page", "size")(data), items: data.items.map(project) })

export const operations = {
  campus_me: {
    title: "确认当前登录用户", path: "/auth/me", fields: {}, result: pick("id", "name"),
  },
  campus_rooms: {
    title: "按楼宇查找教室。整教室申请可指定 is_whole_bookable，列表不代表某时段空闲",
    path: "/seat/rooms",
    fields: {
      building, type: choice("教室类型", ["classroom", "library", "other"]),
      is_study_room: flag("是否开放自习"), is_whole_bookable: flag("是否允许整教室申请"), ...pagination,
    },
    result: page(roomInfo),
  },
  campus_room: {
    title: "查看具体教室和座位，对照座位编号与 ID",
    path: "/seat/rooms/{room_id}", fields: { room_id: room },
    result: data => ({ ...roomInfo(data), seats: data.seats.map(seatInfo) }),
  },
  campus_search_seats: {
    title: "查询可预约座位，先明确日期、时段及楼宇或教室",
    path: "/seat/seats/search",
    fields: {
      ...hours, building, room_id: optional(room),
      outlet: choice("插座类型（无、固定、导轨）", ["none", "fixed", "rail"]), ...pagination,
    },
    result: page(location),
  },
  campus_reserve_seat: {
    title: "预约用户选定的自习座位", write: true,
    path: "/seat/reservations", fields: { seat_id: seat, ...hours }, result: reservation,
  },
  campus_my_reservations: {
    title: "查询我的座位预约历史，取消时使用记录 id",
    path: "/seat/reservations/mine",
    fields: history(["booked", "checked_in", "completed", "cancelled", "no_show"]),
    result: page(item => ({ ...reservation(item), ...location(item) })),
  },
  campus_cancel_reservation: {
    title: "取消我的座位预约，释放座位", write: true,
    path: "/seat/reservations/{reservation_id}/cancel",
    fields: { reservation_id: integer("预约记录 ID（来自 campus_my_reservations）") }, result: reservation,
  },
  campus_apply_room: {
    title: "提交整教室申请，提交后需等待审批", write: true,
    path: "/room/applications",
    fields: {
      room_id: room, start_at: timestamp("开始时间"), end_at: timestamp("结束时间"),
      purpose: text("用途（2–500 字）", 2, 500), attendees: integer("参加人数"),
    },
    result: application,
  },
  campus_my_applications: {
    title: "查询我的教室申请及审批进度",
    path: "/room/applications/mine",
    fields: history(["pending", "approved", "rejected", "withdrawn", "expired", "cancelled"]),
    result: page(application),
  },
  campus_withdraw_application: {
    title: "撤回整教室申请，已获批的申请会取消并释放教室", write: true,
    path: "/room/applications/{application_id}/withdraw",
    fields: { application_id: integer("申请 ID（来自 campus_my_applications）") }, result: application,
  },
  campus_repair_categories: {
    title: "查询当前可用的报修分类", path: "/repair/settings", fields: {}, result: pick("categories"),
  },
  campus_report_repair: {
    title: "上报教室或座位故障", write: true, path: "/repair/orders",
    fields: {
      room_id: room, seat_id: optional(seat), category: text("分类（先查 campus_repair_categories，按原名填写）"),
      description: text("故障描述（2–1000 字）", 2, 1000),
    },
    result: order,
  },
  campus_my_repairs: {
    title: "查询我上报的工单及进度", path: "/repair/orders/mine",
    fields: history(["submitted", "dispatched", "in_progress", "pending_acceptance", "closed", "cancelled"]),
    result: page(order),
  },
  campus_cancel_repair: {
    title: "取消我尚未派单的报修工单", write: true,
    path: "/repair/orders/{order_id}/cancel",
    fields: { order_id: integer("工单 ID（来自 campus_my_repairs）"), reason: text("取消原因（2–200 字）", 2, 200) },
    result: order,
  },
}
