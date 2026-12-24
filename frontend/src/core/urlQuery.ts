/**
 * 列表筛选条件与页码的 URL 同步。
 * 初始化时从当前路由 query 还原；之后变化用 router.replace 写回，保留其他 query 参数，
 * 并响应浏览器前进/后退和外部带 query 的导航。
 */
import { watch } from "vue";
import { useRoute, useRouter, type LocationQuery, type LocationQueryValue } from "vue-router";

/** 一个可同步到 URL 的字段：取自/写回某个状态，并负责字符串解析与格式化 */
export interface QueryField {
  get: () => unknown;
  set: (value: unknown) => void;
  parse: (raw: string) => unknown;
  format: (value: unknown) => string | undefined;
}

/** 自定义字段（用于对象或组合状态上的字段，如时段选择器的日期与整点） */
export function queryField<T>(
  get: () => T,
  set: (value: T) => void,
  parse: (raw: string) => T | undefined,
  format: (value: T) => string | undefined,
): QueryField {
  return {
    get,
    set: (value) => set(value as T),
    parse: (raw) => parse(raw) as unknown,
    format: (value) => format(value as T),
  };
}

function strFormat(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function numParse(raw: string): number | undefined {
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** 字符串筛选；空串视为未设置（从 URL 移除） */
export function stringQuery(ref: { value: unknown }): QueryField {
  return queryField(
    () => ref.value,
    (value) => (ref.value = value),
    (raw) => raw,
    (value) => strFormat(value),
  );
}

/** 数字筛选（状态、教室 ID 等）；非法值视为未设置 */
export function numberQuery(ref: { value: unknown }): QueryField {
  return queryField(
    () => ref.value,
    (value) => (ref.value = value),
    (raw) => numParse(raw),
    (value) => (typeof value === "number" && Number.isFinite(value) ? String(value) : undefined),
  );
}

/** 布尔筛选；`true`/`false` 双向保留（例如用户状态筛选的 false 有含义） */
export function booleanQuery(ref: { value: unknown }): QueryField {
  return queryField(
    () => ref.value,
    (value) => (ref.value = value),
    (raw) => (raw === "true" ? true : raw === "false" ? false : undefined),
    (value) => (typeof value === "boolean" ? String(value) : undefined),
  );
}

function firstValue(raw: LocationQueryValue | LocationQueryValue[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? (raw[0] ?? undefined) : (raw ?? undefined);
  return value === "" ? undefined : value;
}

/**
 * 把 fields 中的字段同步到当前路由 query。
 * key 是 URL 参数名；fields 的引用需在调用前创建好。会保留 query 中不属于 fields 的参数。
 */
export function useUrlQuery(fields: Record<string, QueryField>): void {
  const route = useRoute();
  const router = useRouter();

  // 记录默认值，URL 参数被移除（如浏览器后退）时用于还原
  const defaults: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(fields)) defaults[key] = field.get();

  // 路由 query 变化（前进/后退、外部导航）-> 还原字段。
  // 非法参数即使解析后等于当前默认值，也需从地址栏移除。
  const path = route.path;
  watch(
    () => route.query,
    (query) => {
      if (route.path !== path) return;
      const cleaned = { ...query };
      let invalid = false;
      for (const [key, field] of Object.entries(fields)) {
        const raw = firstValue(query[key]);
        const parsed = raw === undefined ? undefined : field.parse(raw);
        if (key in query && parsed === undefined) {
          delete cleaned[key];
          invalid = true;
        }
        const next = parsed === undefined ? defaults[key] : parsed;
        if (!Object.is(field.get(), next)) field.set(next);
      }
      if (invalid) void router.replace({ path, query: cleaned, hash: route.hash });
    },
    { immediate: true },
  );

  // 字段变化 -> 写回 URL（合并其余 query，保留如 order_id 等导航参数）
  watch(
    () => Object.values(fields).map((field) => field.get()),
    () => {
      const query: LocationQuery = { ...route.query };
      let changed = false;
      for (const [key, field] of Object.entries(fields)) {
        const value = field.get();
        // 默认值不写入 URL：如第 1 页、默认每页条数、未勾选的开关
        const raw = Object.is(value, defaults[key]) ? undefined : field.format(value);
        const current = firstValue(route.query[key]);
        if (raw === undefined) {
          if (key in query) {
            delete query[key];
            changed = true;
          }
        } else if (current !== raw || Array.isArray(route.query[key])) {
          query[key] = raw;
          changed = true;
        }
      }
      if (changed) void router.replace({ path: route.path, query, hash: route.hash });
    },
  );
}
