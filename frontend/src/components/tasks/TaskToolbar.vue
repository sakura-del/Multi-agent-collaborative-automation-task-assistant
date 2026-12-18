<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  Loader2,
  MessageSquarePlus,
  Pause,
  Play,
  RotateCcw,
  Square,
} from "lucide-vue-next";

import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Button } from "@/components/ui/button";
import { MotionDialog } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { SubtaskStatus, TaskControl, TaskStatus } from "@/api/types";

// 人工干预工具栏：只渲染当前状态允许的命令；终止采用零 CLS 弹窗并提示先暂停；补充输入用弹窗收集必填文本
const props = withDefaults(
  defineProps<{
    status: TaskStatus;
    pending?: boolean;
    pendingCommand?: TaskControl["command"] | null;
    selectedNodeId?: string | null;
    selectedNodeStatus?: SubtaskStatus | null;
  }>(),
  { pending: false, pendingCommand: null, selectedNodeId: null, selectedNodeStatus: null }
);

const emit = defineEmits<{ command: [payload: TaskControl] }>();
const { t } = useI18n();

const confirmingCancel = ref(false);
const supplyingInput = ref(false);
const supplyText = ref("");
const supplyError = ref<string | null>(null);
const localPendingCommand = ref<TaskControl["command"] | null>(null);

watch(
  () => props.pending,
  (isPending) => {
    if (!isPending) {
      localPendingCommand.value = null;
    }
  },
);

const TERMINAL = new Set<TaskStatus>(["completed", "failed", "cancelled"]);

const canPause = computed(() => props.status === "running" || props.status === "retrying");
const canResume = computed(() => props.status === "paused");
const canCancel = computed(() => !TERMINAL.has(props.status));
const canRetryNode = computed(
  () =>
    Boolean(props.selectedNodeId) &&
    (props.selectedNodeStatus === "failed" || props.selectedNodeStatus === "waiting_human")
);
const canSupplyInput = computed(
  () => Boolean(props.selectedNodeId) && props.status === "waiting_human"
);
const busy = computed(() => props.pending);
const activeCommand = computed<TaskControl["command"] | null>(() =>
  props.pending ? (props.pendingCommand ?? localPendingCommand.value) : null
);

function send(payload: TaskControl) {
  localPendingCommand.value = payload.command;
  emit("command", payload);
}

function confirmCancel() {
  confirmingCancel.value = false;
  send({ command: "cancel" });
}

function pauseInsteadOfCancel() {
  confirmingCancel.value = false;
  send({ command: "pause" });
}

function submitSupplyInput() {
  const text = supplyText.value.trim();
  if (!text) {
    supplyError.value = t("tasks.toolbar.supplyRequiredError");
    return;
  }
  supplyError.value = null;
  send({
    command: "supply_input",
    node_id: props.selectedNodeId,
    input: { text },
  });
  supplyingInput.value = false;
  supplyText.value = "";
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2" data-test="task-toolbar">
    <Button
      v-if="canPause"
      variant="outline"
      size="sm"
      data-test="control-pause"
      type="button"
      :disabled="busy"
      @click="send({ command: 'pause' })"
    >
      <Loader2
        v-if="activeCommand === 'pause'"
        :size="15"
        class="animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
      <Pause v-else :size="15" aria-hidden="true" />
      <span>{{ activeCommand === "pause" ? t("tasks.toolbar.pausing") : t("tasks.toolbar.pause") }}</span>
    </Button>

    <Button
      v-if="canResume"
      variant="outline"
      size="sm"
      data-test="control-resume"
      type="button"
      :disabled="busy"
      @click="send({ command: 'resume' })"
    >
      <Loader2
        v-if="activeCommand === 'resume'"
        :size="15"
        class="animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
      <Play v-else :size="15" aria-hidden="true" />
      <span>{{ activeCommand === "resume" ? t("tasks.toolbar.resuming") : t("tasks.toolbar.resume") }}</span>
    </Button>

    <Button
      v-if="canRetryNode"
      variant="outline"
      size="sm"
      data-test="control-retry-node"
      type="button"
      :disabled="busy"
      @click="send({ command: 'retry_node', node_id: selectedNodeId })"
    >
      <Loader2
        v-if="activeCommand === 'retry_node'"
        :size="15"
        class="animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
      <RotateCcw v-else :size="15" aria-hidden="true" />
      <span>{{ activeCommand === "retry_node" ? t("tasks.toolbar.retryingNode") : t("tasks.toolbar.retryNode") }}</span>
    </Button>

    <Button
      v-if="canSupplyInput"
      variant="outline"
      size="sm"
      data-test="control-supply-input"
      type="button"
      :disabled="busy"
      @click="supplyingInput = true"
    >
      <Loader2
        v-if="activeCommand === 'supply_input'"
        :size="15"
        class="animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
      <MessageSquarePlus v-else :size="15" aria-hidden="true" />
      <span>{{ activeCommand === "supply_input" ? t("tasks.toolbar.supplyingInput") : t("tasks.toolbar.supplyInput") }}</span>
    </Button>

    <Button
      v-if="canCancel"
      variant="destructive"
      size="sm"
      data-test="control-cancel"
      type="button"
      :disabled="busy"
      @click="confirmingCancel = true"
    >
      <Loader2
        v-if="activeCommand === 'cancel'"
        :size="15"
        class="animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
      <Square v-else :size="15" aria-hidden="true" />
      <span>{{ activeCommand === "cancel" ? t("tasks.toolbar.cancellingTask") : t("tasks.toolbar.cancelTask") }}</span>
    </Button>

    <MotionDialog
      v-model:open="confirmingCancel"
      :title="t('tasks.toolbar.cancelConfirmTitle')"
      :aria-label="t('tasks.toolbar.cancelConfirmAria')"
      :panel-attrs="{ 'data-test': 'cancel-task-dialog', class: 'p-4' }"
    >
      <p class="text-sm leading-relaxed text-muted-foreground">
        {{ t("tasks.toolbar.cancelConfirmDesc") }}
      </p>
      <div class="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button
          v-if="canPause"
          variant="outline"
          size="sm"
          type="button"
          data-test="control-cancel-pause-instead"
          :disabled="busy"
          @click="pauseInsteadOfCancel"
        >
          {{ t("tasks.toolbar.pauseInstead") }}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          data-test="control-cancel-abort"
          @click="confirmingCancel = false"
        >
          {{ t("common.actions.cancel") }}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          type="button"
          data-test="control-cancel-confirm"
          :disabled="busy"
          @click="confirmCancel"
        >
          {{ t("tasks.toolbar.cancelTask") }}
        </Button>
      </div>
    </MotionDialog>

    <MotionDialog
      v-model:open="supplyingInput"
      :title="t('tasks.toolbar.supplyModalTitle')"
      :aria-label="t('tasks.toolbar.supplyModalAria')"
      initial-focus="#supply-input"
      :panel-attrs="{ 'data-test': 'supply-input-modal', class: 'p-4' }"
    >
      <div class="grid gap-1.5">
        <Label for="supply-input">{{ t("tasks.toolbar.supplyLabel") }}</Label>
        <textarea
          id="supply-input"
          v-model="supplyText"
          data-test="supply-input-text"
          rows="3"
          :placeholder="t('tasks.toolbar.supplyPlaceholder')"
          class="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          @keydown.ctrl.enter.prevent="submitSupplyInput"
          @keydown.meta.enter.prevent="submitSupplyInput"
        />
      </div>
      <ErrorBanner :message="supplyError" class="mt-2" @dismiss="supplyError = null" />
      <div class="mt-3 flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" type="button" @click="supplyingInput = false">
          {{ t("common.actions.cancel") }}
        </Button>
        <Button
          data-test="supply-input-submit"
          size="sm"
          type="button"
          @click="submitSupplyInput"
        >
          {{ t("common.actions.submit") }}
        </Button>
      </div>
    </MotionDialog>
  </div>
</template>
