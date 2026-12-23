<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";

import HourRangePicker, { type HourRange } from "@/core/components/HourRangePicker.vue";
import { addDays, bizNow } from "@/core/format";
import { showError } from "@/core/http";
import { DEFAULT_OPEN_HOURS, roomLabel, useRooms } from "@/core/rooms";
import { numberQuery, queryField, stringQuery, useUrlQuery } from "@/core/urlQuery";

import { outletLabel, seatApi, type SeatSearchItem } from "../api";

const { open: OPEN_HOUR, close: CLOSE_HOUR } = DEFAULT_OPEN_HOURS;
const DEFAULT_HOURS = 2;

/** 下一个可预约的整点时段（业务时区）：当前整点已开始，不可约；今天已过关闭时间则取明天。
 * 时长取 DEFAULT_HOURS 与系统参数 max_hours 中较小的一个。 */
function nextBookableSlot(maxHours: number, at: Date = new Date()): HourRange {
  const now = bizNow(at);
  let date = now.date;
  let start = Math.max(now.hour + 1, OPEN_HOUR);
  if (start >= CLOSE_HOUR) {
    date = addDays(now.date, 1);
    start = OPEN_HOUR;
  }
  const hours = Math.min(DEFAULT_HOURS, maxHours);
  return { date, start_hour: start, end_hour: Math.min(start + hours, CLOSE_HOUR) };
}

// 单次预约上限来自系统参数，加载完成前按 1 小时处理
const route = useRoute();
const hasUrlRange = Boolean(route.query.date && route.query.start_hour && route.query.end_hour);
const maxHours = ref(1);
const range = ref<HourRange>(nextBookableSlot(maxHours.value));
const outlet = ref<"fixed" | "rail" | undefined>();
const building = ref<string>();
const roomId = ref<number>();
const { rooms, load: loadRooms } = useRooms({ is_study_room: true });
const buildings = computed(() => [...new Set(rooms.value.map((r) => r.building))]);
const roomOptions = computed(() => rooms.value.filter((r) => !building.value || r.building === building.value));
useUrlQuery({
  date: queryField(
    () => range.value.date,
    (value) => (range.value.date = value),
    (raw) => raw,
    (value) => value || undefined,
  ),
  start_hour: queryField(
    () => range.value.start_hour,
    (value) => (range.value.start_hour = value),
    (raw) => {
      const value = Number(raw);
      return Number.isFinite(value) ? value : range.value.start_hour;
    },
    (value) => (Number.isFinite(value) ? String(value) : undefined),
  ),
  end_hour: queryField(
    () => range.value.end_hour,
    (value) => (range.value.end_hour = value),
    (raw) => {
      const value = Number(raw);
      return Number.isFinite(value) ? value : range.value.end_hour;
    },
    (value) => (Number.isFinite(value) ? String(value) : undefined),
  ),
  building: stringQuery(building),
  room_id: numberQuery(roomId),
  outlet: stringQuery(outlet),
});
watch(building, () => {
  if (roomId.value !== undefined && !roomOptions.value.some((r) => r.id === roomId.value)) {
    roomId.value = undefined;
  }
});
const items = ref<SeatSearchItem[]>([]);
const total = ref(0);
const loading = ref(false);

async function search() {
  loading.value = true;
  try {
    const { data } = await seatApi.GET("/api/v1/seat/seats/search", {
      params: {
        query: {
          ...range.value,
          building: building.value || undefined,
          room_id: roomId.value,
          outlet: outlet.value,
          page: 1,
          size: 50,
        },
      },
    });
    items.value = data!.items;
    total.value = data!.total;
  } catch (e) {
    showError(e);
  } finally {
    loading.value = false;
  }
}

// 进入页面先读取预约参数，再按默认时段搜索，不必先点“搜索”
onMounted(async () => {
  void loadRooms();
  try {
    const { data } = await seatApi.GET("/api/v1/seat/settings");
    maxHours.value = data!.max_hours;
  } catch (e) {
    showError(e);
    return;
  }
  if (!hasUrlRange) range.value = nextBookableSlot(maxHours.value);
  await search();
});

/** 正在预约的座位，期间禁用所有预约按钮，防止重复提交 */
const reservingSeatId = ref<number | null>(null);

async function reserve(item: SeatSearchItem) {
  reservingSeatId.value = item.seat.id;
  try {
    const { data } = await seatApi.POST("/api/v1/seat/reservations", {
      body: { seat_id: item.seat.id, ...range.value },
    });
    ElMessage.success(`已预约 ${item.room.name} ${item.seat.code}，预约号 ${data!.id}`);
    await search();
  } catch (e) {
    showError(e);
  } finally {
    reservingSeatId.value = null;
  }
}
</script>

<template>
  <el-form inline @submit.prevent="search">
    <el-form-item label="时段">
      <HourRangePicker v-model="range" :max-hours="maxHours" :min-date="bizNow().date" />
    </el-form-item>
    <el-form-item label="楼宇">
      <el-select v-model="building" clearable filterable placeholder="不限" style="width: 160px">
        <el-option v-for="b in buildings" :key="b" :label="b" :value="b" />
      </el-select>
    </el-form-item>
    <el-form-item label="教室">
      <el-select v-model="roomId" clearable filterable placeholder="不限" style="width: 190px">
        <el-option v-for="r in roomOptions" :key="r.id" :label="roomLabel(r)" :value="r.id" />
      </el-select>
    </el-form-item>
    <el-form-item label="插座">
      <el-select v-model="outlet" clearable placeholder="不限" style="width: 140px">
        <el-option label="固定插座" value="fixed" />
        <el-option label="移动导轨插座" value="rail" />
      </el-select>
    </el-form-item>
    <el-button type="primary" native-type="submit" :loading="loading">搜索</el-button>
  </el-form>

  <el-table :data="items" v-loading="loading">
    <el-table-column label="楼宇" prop="room.building" />
    <el-table-column label="自习室" prop="room.name" />
    <el-table-column label="座位" prop="seat.code" />
    <el-table-column label="插座">
      <template #default="{ row }">
        {{ outletLabel[row.seat.outlet as SeatSearchItem["seat"]["outlet"]] }}
      </template>
    </el-table-column>
    <el-table-column width="120">
      <template #default="{ row }">
        <el-button
          size="small"
          type="primary"
          :loading="reservingSeatId === row.seat.id"
          :disabled="reservingSeatId !== null"
          @click="reserve(row)"
        >
          预约
        </el-button>
      </template>
    </el-table-column>
  </el-table>
  <p v-if="total">共 {{ total }} 个可预约座位</p>
</template>
