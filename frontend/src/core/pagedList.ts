/**
 * 分页列表的状态与加载，配合 PaginatedTable 使用：
 *
 *   const { items, total, page, size, loading, load, reload } = usePagedList((p) =>
 *     api.GET("/api/v1/...", { params: { query: { ...filters, ...p } } }).then((r) => r.data!),
 *   );
 *
 * 翻页时 load() 当前页；筛选条件变化或改每页条数时调用 reload() 回到第 1 页，避免停在越界页上。
 */
import { ref, watch, type Ref } from "vue";

import { showError } from "@/core/http";
import { queryField, useUrlQuery, type QueryField } from "@/core/urlQuery";

export interface PageOf<T> {
  items: T[];
  total: number;
}

export interface PagedListOptions {
  /** 需要同步到 URL 的筛选条件，key 为 URL 参数名 */
  query?: Record<string, QueryField>;
  /** 页码 / 每页条数的 URL 参数名，默认 page / size */
  pageKey?: string;
  sizeKey?: string;
  /** 是否把页码与筛选同步到 URL，默认同步 */
  syncUrl?: boolean;
}

// 只限制分页参数，普通数字筛选仍允许 0。页大小与 PaginatedTable 的选项一致。
function paginationQuery(field: Ref<number>, sizes?: number[]) {
  return queryField(
    () => field.value,
    (value) => (field.value = value),
    (raw) => {
      const value = Number(raw);
      return /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(value) && (!sizes || sizes.includes(value))
        ? value
        : undefined;
    },
    String,
  );
}

export function usePagedList<T>(
  fetchPage: (p: { page: number; size: number }) => Promise<PageOf<T>>,
  options: PagedListOptions = {},
) {
  const items = ref([]) as Ref<T[]>;
  const total = ref(0);
  const page = ref(1);
  const size = ref(10);
  const loading = ref(false);

  if (options.syncUrl !== false) {
    useUrlQuery({
      ...(options.query ?? {}),
      [options.pageKey ?? "page"]: paginationQuery(page),
      [options.sizeKey ?? "size"]: paginationQuery(size, [10, 20, 50]),
    });
  }

  let latest = 0;
  let resettingAfterError = false;
  async function load() {
    const request = ++latest;
    loading.value = true;
    try {
      const data = await fetchPage({ page: page.value, size: size.value });
      if (request !== latest) return;
      items.value = data.items;
      total.value = data.total;
    } catch (e) {
      if (request !== latest) return;
      items.value = [];
      total.value = 0;
      // 空表时分页器会回到第 1 页，避免因此自动重试并覆盖失败状态。
      if (page.value !== 1) {
        resettingAfterError = true;
        page.value = 1;
      }
      showError(e);
    } finally {
      if (request === latest) loading.value = false;
    }
  }

  /** 回到第 1 页重新加载（已在第 1 页时直接加载，否则由翻页触发加载） */
  function reload() {
    if (page.value === 1) void load();
    else page.value = 1;
  }

  watch(page, (current) => {
    const skip = resettingAfterError && current === 1;
    resettingAfterError = false;
    if (!skip) void load();
  });
  watch(size, reload);

  return { items, total, page, size, loading, load, reload };
}
