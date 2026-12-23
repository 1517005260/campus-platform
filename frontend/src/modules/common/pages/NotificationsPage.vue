<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import PaginatedTable from "@/core/components/PaginatedTable.vue";
import { useAuthStore } from "@/core/auth/store";
import { fmtTime } from "@/core/format";
import { showError } from "@/core/http";
import { useNotificationStore } from "@/core/notifications";
import { usePagedList } from "@/core/pagedList";
import { booleanQuery } from "@/core/urlQuery";

import { commonApi, type NotificationOut } from "../api";

const store = useNotificationStore();
const router = useRouter();
const auth = useAuthStore();
const onlyUnread = ref(false);
const { items, total, page, size, loading, load, reload } = usePagedList(
  (p) =>
    commonApi
      .GET("/api/v1/notifications", { params: { query: { unread: onlyUnread.value || undefined, ...p } } })
      .then((r) => r.data!),
  { query: { unread: booleanQuery(onlyUnread) } },
);

async function markRead(n: NotificationOut) {
  if (n.read_at) return;
  try {
    await commonApi.POST("/api/v1/notifications/{notification_id}/read", {
      params: { path: { notification_id: n.id } },
    });
    await Promise.all([load(), store.refresh()]);
  } catch (e) {
    showError(e);
  }
}

async function markAll() {
  try {
    await commonApi.POST("/api/v1/notifications/read-all");
    await Promise.all([load(), store.refresh()]);
  } catch (e) {
    showError(e);
  }
}

/** 点击通知：先标为已读；报修工单通知再跳转到对应工单详情 */
async function onRowClick(n: NotificationOut) {
  await markRead(n);
  const target = n.ref;
  if (!target || target.module !== "m3" || target.type !== "work_order" || typeof target.id !== "number") {
    return;
  }
  const query = { order_id: String(target.id) };
  if (auth.can("repair:dispatch", "repair:work", "repair:manage")) {
    await router.push({ path: "/repair/orders", query });
  } else if (auth.can("repair:report")) {
    await router.push({ path: "/repair/mine", query });
  }
}

watch(onlyUnread, reload);
onMounted(load);
</script>

<template>
  <div class="toolbar">
    <el-switch v-model="onlyUnread" active-text="只看未读" />
    <el-button :disabled="store.unread === 0" @click="markAll">全部标为已读</el-button>
  </div>
  <PaginatedTable
    :data="items"
    :loading="loading"
    :total="total"
    v-model:page="page"
    v-model:size="size"
    empty-text="暂无通知"
    @row-click="onRowClick"
  >
    <el-table-column width="70">
      <template #default="{ row }">
        <el-tag v-if="!row.read_at" size="small" type="danger">未读</el-tag>
      </template>
    </el-table-column>
    <el-table-column label="标题" prop="title" width="220" />
    <el-table-column label="内容" prop="content" />
    <el-table-column label="时间" width="180">
      <template #default="{ row }">{{ fmtTime(row.created_at) }}</template>
    </el-table-column>
    <el-table-column width="110">
      <template #default="{ row }">
        <el-button v-if="!row.read_at" size="small" link type="primary" @click.stop="markRead(row)">
          标为已读
        </el-button>
      </template>
    </el-table-column>
  </PaginatedTable>
</template>

<style scoped>
.toolbar {
  display: flex;
  justify-content: space-between;
  margin-bottom: 12px;
}
</style>
