<script setup lang="ts">
import { Keyboard } from "lucide-vue-next";

import { MotionDialog } from "@/components/ui/dialog";
import { formatShortcut } from "@/utils/platform";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (event: "update:open", value: boolean): void;
}>();

const GLOBAL_SHORTCUTS = [
  { label: "打开 / 关闭命令面板", keys: [formatShortcut("K")] },
  { label: "唤起 / 收起 AI 助手", keys: [formatShortcut("J")] },
  { label: "折叠 / 展开左侧栏", keys: [formatShortcut("B")] },
  { label: "打开本快捷键速查", keys: ["Shift", "?"] },
  { label: "关闭当前弹层或确认条", keys: ["Esc"] },
];

const WORKFLOW_SHORTCUTS = [
  { label: "快速输入提交 / 发送消息", keys: ["Enter"] },
  { label: "输入框内换行", keys: ["Shift", "Enter"] },
  { label: "提交多行表单 / 重发消息编辑", keys: [formatShortcut("Enter")] },
];
</script>

<template>
  <MotionDialog
    :open="props.open"
    data-test="shortcuts-help-dialog"
    aria-label="快捷键速查"
    class="max-w-md border-border-strong bg-popover p-5 text-popover-foreground"
    @update:open="emit('update:open', $event)"
  >
    <div class="space-y-4">
      <div class="flex items-center justify-between gap-2 border-b border-border pb-3">
        <div class="flex items-center gap-2">
          <Keyboard :size="16" class="text-primary" aria-hidden="true" />
          <h2 class="text-sm font-semibold text-foreground">快捷键速查</h2>
        </div>
        <kbd class="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          ESC
        </kbd>
      </div>

      <div class="space-y-3 text-xs">
        <div>
          <p class="mb-1.5 text-[11px] font-medium text-muted-foreground">全局导航与壳层</p>
          <ul class="space-y-1.5">
            <li
              v-for="item in GLOBAL_SHORTCUTS"
              :key="item.label"
              class="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-2.5 py-1.5"
            >
              <span class="text-foreground">{{ item.label }}</span>
              <span class="flex shrink-0 items-center gap-1">
                <kbd
                  v-for="k in item.keys"
                  :key="k"
                  class="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                >
                  {{ k }}
                </kbd>
              </span>
            </li>
          </ul>
        </div>

        <div>
          <p class="mb-1.5 text-[11px] font-medium text-muted-foreground">输入与会话操作</p>
          <ul class="space-y-1.5">
            <li
              v-for="item in WORKFLOW_SHORTCUTS"
              :key="item.label"
              class="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-2.5 py-1.5"
            >
              <span class="text-foreground">{{ item.label }}</span>
              <span class="flex shrink-0 items-center gap-1">
                <kbd
                  v-for="k in item.keys"
                  :key="k"
                  class="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                >
                  {{ k }}
                </kbd>
              </span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  </MotionDialog>
</template>
