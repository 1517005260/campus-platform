import { ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { showError } from "@/core/http";

import { repairApi, type WorkOrder } from "../api";

/** 两个工单列表共用通知深链，关闭详情时保留列表筛选与分页。 */
export function useOrderDetail() {
  const route = useRoute();
  const router = useRouter();
  const detailVisible = ref(false);
  const detailOrder = ref<WorkOrder | null>(null);
  let latest = 0;

  function showDetail(order: WorkOrder) {
    ++latest;
    detailOrder.value = order;
    detailVisible.value = true;
  }

  watch(
    () => route.query.order_id,
    async (raw) => {
      const request = ++latest;
      detailVisible.value = false;
      const id = Number(Array.isArray(raw) ? raw[0] : raw);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      try {
        const { data } = await repairApi.GET("/api/v1/repair/orders/{order_id}", {
          params: { path: { order_id: id } },
        });
        if (request === latest) showDetail(data!);
      } catch (e) {
        if (request === latest) showError(e);
      }
    },
    { immediate: true },
  );

  function setVisible(visible: boolean) {
    if (visible === detailVisible.value) return;
    detailVisible.value = visible;
    if (visible || !("order_id" in route.query)) return;
    ++latest;
    const query = { ...route.query };
    delete query.order_id;
    void router.replace({ path: route.path, query, hash: route.hash });
  }

  return { detailVisible, detailOrder, showDetail, setVisible };
}
