<script setup lang="ts">
/** 预约情况（运营/管理查看）：按业务日期范围、教室、状态筛选预约记录。 */
import { computed, onMounted, ref, watch } from "vue";

import PaginatedTable from "@/core/components/PaginatedTable.vue";
import { fmtTime } from "@/core/format";
import { usePagedList } from "@/core/pagedList";
import { roomLabel, useRooms } from "@/core/rooms";
import { numberQuery, stringQuery } from "@/core/urlQuery";

import { seatApi, type ReservationDetail } from "../api";

const statusLabel: Record<ReservationDetail["status"], string> = {
  booked: "已预约",
  checked_in: "已签到",
  completed: "已完成",
  cancelled: "已取消",
  no_show: "未签到（违约）",
};
const cancelReasonLabel: Record<string, string> = {
  USER: "本人取消",
  NO_CHECK_IN: "超时未签到",
  ADMIN_DISABLED: "管理员停用座位或教室",
  BLOCKED_BY_M2: "教室被整间借用",
  BLOCKED_BY_M3: "教室维修",
};
const statusOptions = Object.entries(statusLabel).map(([value, label]) => ({ value, label }));

const dateFrom = ref<string>();
const dateTo = ref<string>();
const invalidRange = computed(() => !!dateFrom.value && !!dateTo.value && dateFrom.value > dateTo.value);
const roomId = ref<number>();
const status = ref<ReservationDetail["status"]>();
const { rooms, load: loadRooms } = useRooms({ is_study_room: true });

const { items, total, page, size, loading, load, reload } = usePagedList(
  async (p) => {
    if (invalidRange.value) return { items: [], total: 0 };
    const { data } = await seatApi.GET("/api/v1/seat/reservations", {
      params: {
        query: {
          date_from: dateFrom.value || undefined,
          date_to: dateTo.value || undefined,
          room_id: roomId.value,
          status: status.value,
          ...p,
        },
      },
    });
    return data!;
  },
  {
    query: {
      date_from: stringQuery(dateFrom),
      date_to: stringQuery(dateTo),
      room_id: numberQuery(roomId),
      status: stringQuery(status),
    },
  },
);
watch([dateFrom, dateTo, roomId, status], reload);

onMounted(() => {
  void loadRooms();
  void load();
});
</script>

<template>
  <el-form inline @submit.prevent="reload">
    <el-form-item label="日期" :error="invalidRange ? '结束日期不能早于开始日期' : ''">
      <el-date-picker v-model="dateFrom" type="date" value-format="YYYY-MM-DD" placeholder="开始日期" />
      <span style="margin: 0 8px">至</span>
      <el-date-picker v-model="dateTo" type="date" value-format="YYYY-MM-DD" placeholder="结束日期" />
    </el-form-item>
    <el-form-item label="自习室">
      <el-select v-model="roomId" clearable filterable placeholder="全部" style="width: 200px">
        <el-option v-for="r in rooms" :key="r.id" :label="roomLabel(r)" :value="r.id" />
      </el-select>
    </el-form-item>
    <el-form-item label="状态">
      <el-select v-model="status" clearable placeholder="全部" style="width: 140px">
        <el-option v-for="o in statusOptions" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
    </el-form-item>
    <el-button type="primary" native-type="submit" :loading="loading" :disabled="invalidRange">查询</el-button>
  </el-form>

  <PaginatedTable :data="items" :loading="loading" :total="total" v-model:page="page" v-model:size="size">
    <el-table-column label="预约号" prop="id" width="80" />
    <el-table-column label="楼宇" prop="room.building" width="130" />
    <el-table-column label="自习室" prop="room.name" width="120" />
    <el-table-column label="座位" prop="seat.code" width="80" />
    <el-table-column label="用户 ID" prop="user_id" width="90" />
    <el-table-column label="开始">
      <template #default="{ row }">{{ fmtTime(row.start_at) }}</template>
    </el-table-column>
    <el-table-column label="结束">
      <template #default="{ row }">{{ fmtTime(row.end_at) }}</template>
    </el-table-column>
    <el-table-column label="状态" width="110">
      <template #default="{ row }">{{ statusLabel[row.status as ReservationDetail["status"]] }}</template>
    </el-table-column>
    <el-table-column label="取消原因" show-overflow-tooltip>
      <template #default="{ row }">{{
        row.cancel_reason ? (cancelReasonLabel[row.cancel_reason] ?? row.cancel_reason) : ""
      }}</template>
    </el-table-column>
    <el-table-column label="签到时间">
      <template #default="{ row }">{{ fmtTime(row.checked_in_at) || "—" }}</template>
    </el-table-column>
  </PaginatedTable>
</template>
