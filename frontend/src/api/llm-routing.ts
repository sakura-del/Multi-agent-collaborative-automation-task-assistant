import { t } from "@/i18n";
import api from "./client";

// 节点级模型路由（Issue #22 延伸：混合路由的用户级配置）。
//
// 语义：
// - 六个节点类型（planner/search/extract/write/validate/review）各可绑定一把凭据；
// - 未配置的节点 = 跟随任务勾选的模型（默认行为不变）；
// - 后端执行时按「用户路由 > 平台路由 > 任务勾选」的优先级解析。

export interface RoutingStageItem {
  value: string;
  label: string;
  hint: string;
}

const ROUTING_STAGE_KEYS = [
  "planner",
  "search",
  "extract",
  "write",
  "validate",
  "review",
] as const;

/** 获取当前语言下的可路由节点列表（顺序即 UI 展示顺序） */
export function getRoutingStages(): RoutingStageItem[] {
  return ROUTING_STAGE_KEYS.map((key) => ({
    value: key,
    label: t(`settings.models.routingStages.${key}.label`),
    hint: t(`settings.models.routingStages.${key}.hint`),
  }));
}

/**
 * 可路由的节点类型与展示名（Proxy 动态代理至 getRoutingStages()，确保非组件模块与既有调用方随语言热切换实时更新）。
 */
export const ROUTABLE_NODE_TYPES: RoutingStageItem[] = new Proxy([] as RoutingStageItem[], {
  get(_target, prop, receiver) {
    const stages = getRoutingStages();
    const value = Reflect.get(stages, prop, receiver);
    return typeof value === "function" ? value.bind(stages) : value;
  },
  has(_target, prop) {
    return Reflect.has(getRoutingStages(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(getRoutingStages());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getRoutingStages(), prop);
  },
});

export interface NodeRouteItem {
  node_type: string;
  credential_id: string;
  credential_name: string;
  model: string;
  provider: string;
}

export interface NodeRoutingState {
  routes: NodeRouteItem[];
}

/** 列出我的节点路由 */
export async function listNodeRouting(): Promise<NodeRouteItem[]> {
  const response = await api.get<NodeRoutingState>("/llm-routing");
  return response.data.routes;
}

/** 全量替换：条目缺失/credential_id 为 null 的节点 = 移除路由（跟随任务勾选） */
export async function updateNodeRouting(
  routes: { node_type: string; credential_id: string | null }[],
): Promise<NodeRouteItem[]> {
  const response = await api.put<NodeRoutingState>("/llm-routing", { routes });
  return response.data.routes;
}
