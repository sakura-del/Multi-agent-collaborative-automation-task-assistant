import common from "./common";
import publicMessages from "./public";
import tasks from "./tasks";
import knowledge from "./knowledge";
import research from "./research";
import settings from "./settings";

/** 将字面量深度映射为对应的基础原始类型（string / number / boolean），同时保持对象键结构与数组长度/元素结构严格一致。 */
export type DeepStringSchema<T> = T extends readonly (infer U)[]
  ? readonly DeepStringSchema<U>[]
  : T extends Record<string, unknown>
    ? { readonly [K in keyof T]: DeepStringSchema<T[K]> }
    : T extends number
      ? number
      : T extends boolean
        ? boolean
        : string;

const zhCN = {
  common,
  public: publicMessages,
  tasks,
  knowledge,
  research,
  settings,
} as const;

export type MessageSchema = DeepStringSchema<typeof zhCN>;
export default zhCN;
