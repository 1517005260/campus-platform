<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, nextTick, onMounted, ref, shallowRef, watch } from "vue";

import HourRangePicker, { type HourRange } from "@/core/components/HourRangePicker.vue";
import PaginatedTable from "@/core/components/PaginatedTable.vue";
import { addDays, bizNow } from "@/core/format";
import { showError } from "@/core/http";
import { usePagedList } from "@/core/pagedList";
import { bookableHours, DEFAULT_OPEN_HOURS, fetchAllRooms, roomLabel, type Room } from "@/core/rooms";
import { numberQuery, queryField, stringQuery } from "@/core/urlQuery";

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

// 时段的初值留空，避免 URL 省略恰好等于当前默认值的字段，导致稍后刷新时段漂移。
const maxHours = ref<number>();
const range = ref<HourRange>({ date: "", start_hour: -1, end_hour: -1 });
const outlet = ref<"fixed" | "rail" | undefined>();
const building = ref<string>();
const roomId = ref<number>();
const rooms = ref<Room[]>([]);
const buildings = computed(() => [...new Set(rooms.value.map((r) => r.building))]);
const roomOptions = computed(() => rooms.value.filter((r) => !building.value || r.building === building.value));
const selectedRoom = computed(() => roomOptions.value.find((r) => r.id === roomId.value));
const openHours = computed(() => selectedRoom.value?.open_hours);
const ready = ref(false);
const failed = ref(false);
const canSearch = computed(
  () =>
    ready.value &&
    range.value.date >= bizNow().date &&
    (roomId.value == null || !!openHours.value?.length) &&
    !!bookableHours(openHours.value, range.value.date),
);

function hourQuery(key: "start_hour" | "end_hour") {
  return queryField(
    () => range.value[key],
    (value) => (range.value[key] = value < 0 ? nextBookableSlot(maxHours.value ?? DEFAULT_HOURS)[key] : value),
    (raw) => (Number.isInteger(Number(raw)) ? Number(raw) : -1),
    String,
  );
}

const filters = computed(() => ({
  ...range.value,
  building: building.value || undefined,
  room_id: roomId.value,
  outlet: outlet.value,
}));
const searched = shallowRef<typeof filters.value>();
const { items, total, page, size, loading, load, reload } = usePagedList<SeatSearchItem>(
  async (pagination) => {
    if (!canSearch.value) return { items: [], total: 0 };
    searched.value = filters.value;
    const { data } = await seatApi.GET("/api/v1/seat/seats/search", {
      params: { query: { ...searched.value, ...pagination } },
    });
    return data!;
  },
  {
    query: {
      date: queryField(
        () => range.value.date,
        (value) => (range.value.date = value || nextBookableSlot(DEFAULT_HOURS).date),
        (raw) => raw,
        String,
      ),
      start_hour: hourQuery("start_hour"),
      end_hour: hourQuery("end_hour"),
      building: stringQuery(building),
      room_id: numberQuery(roomId),
      outlet: stringQuery(outlet),
    },
  },
);

watch(building, () => {
  if (ready.value && !selectedRoom.value) roomId.value = undefined;
});
// 等选择器按开放时间和预约上限校正结束整点，再按最终筛选查询。
watch(
  filters,
  () => {
    if (ready.value) reload();
  },
  { flush: "post" },
);

async function initialize() {
  failed.value = false;
  try {
    const [list, { data }] = await Promise.all([
      fetchAllRooms({ is_study_room: true }),
      seatApi.GET("/api/v1/seat/settings"),
    ]);
    rooms.value = list;
    const defaults = nextBookableSlot(data!.max_hours);
    if (!range.value.date) range.value.date = defaults.date;
    if (range.value.start_hour < 0) range.value.start_hour = defaults.start_hour;
    if (range.value.end_hour < 0)
      range.value.end_hour = range.value.start_hour + Math.min(DEFAULT_HOURS, data!.max_hours);
    maxHours.value = data!.max_hours;
    await nextTick();
    ready.value = true;
    await load();
  } catch (e) {
    failed.value = true;
    showError(e);
  }
}
onMounted(initialize);

/** 正在预约的座位，期间禁用所有预约按钮，防止重复提交 */
const reservingSeatId = ref<number | null>(null);

async function reserve(item: SeatSearchItem) {
  if (!canSearch.value || loading.value || reservingSeatId.value !== null || !items.value.includes(item)) return;
  if (searched.value !== filters.value) return;
  const { date, start_hour, end_hour } = searched.value;
  reservingSeatId.value = item.seat.id;
  try {
    const { data } = await seatApi.POST("/api/v1/seat/reservations", {
      body: { seat_id: item.seat.id, date, start_hour, end_hour },
    });
    ElMessage.success(`已预约 ${item.room.name} ${item.seat.code}，预约号 ${data!.id}`);
    await load();
  } catch (e) {
    showError(e);
  } finally {
    reservingSeatId.value = null;
  }
}
</script>

<template>
  <el-button v-if="failed" @click="initialize">重新加载教室与预约参数</el-button>
  <el-form v-if="maxHours" inline @submit.prevent="reload">
    <el-form-item label="时段">
      <HourRangePicker v-model="range" :open-hours="openHours" :max-hours="maxHours" :min-date="bizNow().date" />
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
    <el-button type="primary" native-type="submit" :loading="loading" :disabled="!canSearch">搜索</el-button>
  </el-form>

  <el-text v-if="ready && roomId != null && !openHours?.length" type="warning">所选教室不可用或未设置开放时间</el-text>
  <PaginatedTable
    v-if="ready && (total || !loading)"
    v-model:page="page"
    v-model:size="size"
    :data="loading || searched !== filters ? [] : items"
    :loading="loading"
    :total="total"
    :empty-text="canSearch ? '暂无可预约座位，请尝试其他时段或检查我的预约是否冲突' : '请选择可预约时段'"
  >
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
  </PaginatedTable>
</template>
