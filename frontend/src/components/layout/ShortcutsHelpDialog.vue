<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Keyboard } from "lucide-vue-next";

import { MotionDialog } from "@/components/ui/dialog";
import { formatShortcut } from "@/utils/platform";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (event: "update:open", value: boolean): void;
}>();

const { t } = useI18n();

const globalShortcuts = computed(() => [
  { label: t("common.nav.shortcuts.toggleCommand"), keys: [formatShortcut("K")] },
  { label: t("common.nav.shortcuts.toggleAi"), keys: [formatShortcut("J")] },
  { label: t("common.nav.shortcuts.toggleSidebar"), keys: [formatShortcut("B")] },
  { label: t("common.nav.shortcuts.openShortcuts"), keys: ["Shift", "?"] },
  { label: t("common.nav.shortcuts.closeOverlay"), keys: ["Esc"] },
]);

const workflowShortcuts = computed(() => [
  { label: t("common.nav.shortcuts.submitOrSend"), keys: ["Enter"] },
  { label: t("common.nav.shortcuts.newline"), keys: ["Shift", "Enter"] },
  { label: t("common.nav.shortcuts.submitMultiline"), keys: [formatShortcut("Enter")] },
]);
</script>

<template>
  <MotionDialog
    :open="props.open"
    data-test="shortcuts-help-dialog"
    :aria-label="t('common.nav.shortcuts.title')"
    class="max-w-md border-border-strong bg-popover p-5 text-popover-foreground"
    @update:open="emit('update:open', $event)"
  >
    <div class="space-y-4">
      <div class="flex items-center justify-between gap-2 border-b border-border pb-3">
        <div class="flex items-center gap-2">
          <Keyboard :size="16" class="text-primary" aria-hidden="true" />
          <h2 class="text-sm font-semibold text-foreground">
            {{ t("common.nav.shortcuts.title") }}
          </h2>
        </div>
        <kbd class="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          ESC
        </kbd>
      </div>

      <div class="space-y-3 text-xs">
        <div>
          <p class="mb-1.5 text-[11px] font-medium text-muted-foreground">
            {{ t("common.nav.shortcuts.globalGroup") }}
          </p>
          <ul class="space-y-1.5">
            <li
              v-for="item in globalShortcuts"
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
          <p class="mb-1.5 text-[11px] font-medium text-muted-foreground">
            {{ t("common.nav.shortcuts.workflowGroup") }}
          </p>
          <ul class="space-y-1.5">
            <li
              v-for="item in workflowShortcuts"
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
