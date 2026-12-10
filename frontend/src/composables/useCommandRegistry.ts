import {
  computed,
  onBeforeUnmount,
  ref,
  toValue,
  watch,
  type Component,
  type ComputedRef,
  type MaybeRefOrGetter,
} from "vue";

export interface RegisteredCommand {
  id: string;
  label: string;
  group?: string;
  keywords?: string;
  shortcut?: string;
  icon?: Component;
  run: () => void;
}

const registryEntries = ref<Array<{ token: symbol; commands: RegisteredCommand[] }>>([]);

/**
 * 供具体页面/模块在挂载期向全局命令面板动态注册上下文指令，组件卸载时自动清理（#143 #1）。
 */
export function registerCommands(source: MaybeRefOrGetter<RegisteredCommand[]>): void {
  const token = Symbol("CommandRegistrySource");

  const stop = watch(
    () => toValue(source),
    (nextList) => {
      const others = registryEntries.value.filter((entry) => entry.token !== token);
      registryEntries.value = nextList.length
        ? [...others, { token, commands: nextList }]
        : others;
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    stop();
    registryEntries.value = registryEntries.value.filter((entry) => entry.token !== token);
  });
}

/** 聚合所有当前挂载页面注册的动态指令 */
export function useRegisteredCommands(): ComputedRef<RegisteredCommand[]> {
  return computed(() => registryEntries.value.flatMap((entry) => entry.commands));
}
