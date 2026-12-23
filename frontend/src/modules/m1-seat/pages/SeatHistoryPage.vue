<script setup lang="ts">
/** 座位状态历史：给 seat:stats（以及教室管理员）查看教室座位状态变化与写入来源的入口。 */
import { onMounted, ref, watch } from "vue";

import { fmtTime } from "@/core/format";
import { showError } from "@/core/http";
import { roomLabel, useRooms } from "@/core/rooms";
import { numberQuery, useUrlQuery } from "@/core/urlQuery";

import { outletLabel, seatApi, type RoomDetail, type Seat, type StatusHistoryItem } from "../api";

const stateLabel: Record<string, string> = {
  reserved: "被预约",
  released: "释放",
  blocked: "封闭",
  unblocked: "解封",
};
const sourceLabel: Record<string, string> = {
  M1_RESERVATION: "预约",
  M1_ADMIN: "管理员",
  M2_OCCUPY: "整室占用",
  M3_MAINTENANCE: "维修下架",
};

const { rooms, load: loadRooms } = useRooms();
const roomId = ref<number>();
useUrlQuery({ room_id: numberQuery(roomId) });
const detail = ref<RoomDetail | null>(null);
const loading = ref(false);

async function loadDetail() {
  if (roomId.value === undefined) {
    detail.value = null;
    return;
  }
  loading.value = true;
  try {
    const { data } = await seatApi.GET("/api/v1/seat/rooms/{room_id}", {
      params: { path: { room_id: roomId.value } },
    });
    detail.value = data!;
  } catch (e) {
    detail.value = null;
    showError(e);
  } finally {
    loading.value = false;
  }
}

watch(roomId, () => void loadDetail());

const historyVisible = ref(false);
const historySeatCode = ref("");
const history = ref<StatusHistoryItem[]>([]);

async function showHistory(seat: Seat) {
  try {
    const { data } = await seatApi.GET("/api/v1/seat/seats/{seat_id}/status-history", {
      params: { path: { seat_id: seat.id } },
    });
    historySeatCode.value = seat.code;
    history.value = data!;
    historyVisible.value = true;
  } catch (e) {
    showError(e);
  }
}

function historyRange(row: StatusHistoryItem): string {
  if (!row.start_at && !row.end_at) return "—";
  return `${fmtTime(row.start_at) || "—"} 至 ${fmtTime(row.end_at) || "—"}`;
}

onMounted(() => {
  void loadRooms();
  if (roomId.value !== undefined) void loadDetail();
});
</script>

<template>
  <el-form inline @submit.prevent="loadDetail">
    <el-form-item label="自习室">
      <el-select v-model="roomId" filterable clearable placeholder="选择教室" style="width: 240px">
        <el-option v-for="r in rooms" :key="r.id" :label="roomLabel(r)" :value="r.id" />
      </el-select>
    </el-form-item>
    <el-button type="primary" native-type="submit" :loading="loading">刷新</el-button>
  </el-form>

  <el-table v-if="detail" :data="detail.seats" v-loading="loading">
    <el-table-column label="座位号" prop="code" width="100" />
    <el-table-column label="插座" width="100">
      <template #default="{ row }">{{ outletLabel[row.outlet as Seat["outlet"]] }}</template>
    </el-table-column>
    <el-table-column label="状态" width="100">
      <template #default="{ row }">
        <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" size="small">
          {{ row.status === "enabled" ? "启用" : "停用" }}
        </el-tag>
      </template>
    </el-table-column>
    <el-table-column label="操作" width="160">
      <template #default="{ row }">
        <el-button size="small" @click="showHistory(row)">状态历史</el-button>
      </template>
    </el-table-column>
  </el-table>

  <el-dialog v-model="historyVisible" :title="`座位 ${historySeatCode} 状态历史`" width="720px">
    <el-table :data="history">
      <el-table-column label="时间" width="170">
        <template #default="{ row }">{{ fmtTime(row.at) }}</template>
      </el-table-column>
      <el-table-column label="动作" width="90">
        <template #default="{ row }">{{ stateLabel[row.state] ?? row.state }}</template>
      </el-table-column>
      <el-table-column label="来源" width="110">
        <template #default="{ row }">{{ sourceLabel[row.source] ?? row.source }}</template>
      </el-table-column>
      <el-table-column label="关联单号" prop="ref_id" width="90" />
      <el-table-column label="时段">
        <template #default="{ row }">{{ historyRange(row) }}</template>
      </el-table-column>
    </el-table>
  </el-dialog>
</template>
