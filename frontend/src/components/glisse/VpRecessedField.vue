<script lang="ts">
/** 微凹表单控件形态 */
export type VpRecessedFieldKind = "input" | "textarea" | "select" | "switch";

/** 下拉选项定义 */
export interface VpRecessedFieldOption {
  /** 选项值 */
  value: string;
  /** 选项展示文案 */
  label: string;
  /** 是否禁用该选项 */
  disabled?: boolean;
}
</script>

<script setup lang="ts">
import { computed, useId } from "vue";
import { ChevronDown } from "lucide-vue-next";

import { cn } from "@/lib/utils";

/**
 * 微凹输入 / 文本域 / 自定义下拉 / 无原生蓝框美化开关组件。
 *
 * 夜间锁定 `--vp-glisse-field-bg` (`#142033`) 与自定义右侧 SVG 下拉箭头；
 * `kind="switch"` 内嵌 `sr-only` `<input type="checkbox">` 兼顾无障碍与单元测试兼容性。
 */
const props = withDefaults(
  defineProps<{
    /** 控件形态 */
    kind?: VpRecessedFieldKind;
    /** 双向绑定值 */
    modelValue?: string | number | boolean;
    /** 字段标题 */
    label?: string;
    /** 辅助说明文案 */
    hint?: string;
    /** 校验错误信息 */
    error?: string;
    /** 原生控件 id（不传则自动生成唯一 id） */
    id?: string;
    /** 占位提示文案 */
    placeholder?: string;
    /** 是否禁用 */
    disabled?: boolean;
    /** 是否处于校验错误态 */
    invalid?: boolean;
    /** textarea 行数 */
    rows?: number;
    /** select 选项列表 */
    options?: readonly VpRecessedFieldOption[];
    /** 原生输入元素 data-test 钩子 */
    inputTestId?: string;
  }>(),
  {
    kind: "input",
    modelValue: "",
    label: undefined,
    hint: undefined,
    error: undefined,
    id: undefined,
    placeholder: undefined,
    disabled: false,
    invalid: false,
    rows: 3,
    options: () => [],
    inputTestId: undefined,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string | number | boolean];
  change: [value: string | number | boolean];
}>();

const generatedId = useId();
const fieldId = computed(() => props.id ?? `vp-field-${generatedId}`);
const isInvalid = computed(() => Boolean(props.invalid || props.error));
const isChecked = computed(() => Boolean(props.modelValue));

const controlBaseClass = computed(() =>
  cn(
    "w-full rounded-[var(--vp-glisse-radius-control)] border bg-[var(--vp-glisse-field-bg)] text-[13px] text-[var(--vp-glisse-text-primary)] placeholder:text-[var(--vp-glisse-text-muted)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vp-glisse-focus-ring)] motion-reduce:transition-none",
    isInvalid.value
      ? "border-destructive/70 focus-visible:ring-destructive/60"
      : "border-[var(--vp-glisse-hairline)] focus-visible:border-sky-500/60",
    props.disabled && "cursor-not-allowed opacity-55",
  ),
);

function onTextInput(event: Event) {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement;
  emit("update:modelValue", target.value);
}

function onSelectChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  emit("update:modelValue", target.value);
  emit("change", target.value);
}

function onSwitchChange(event: Event) {
  const target = event.target as HTMLInputElement;
  emit("update:modelValue", target.checked);
  emit("change", target.checked);
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <!-- 开关形态：外层点击联动 sr-only checkbox，彻底消灭原生蓝色复选框 -->
    <template v-if="props.kind === 'switch'">
      <label
        :for="fieldId"
        :class="
          cn(
            'inline-flex w-fit items-center gap-2.5 select-none',
            props.disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer',
          )
        "
      >
        <span class="relative inline-flex items-center">
          <input
            :id="fieldId"
            type="checkbox"
            role="switch"
            class="peer sr-only"
            :data-test="props.inputTestId"
            :checked="isChecked"
            :disabled="props.disabled"
            :aria-checked="isChecked"
            :aria-invalid="isInvalid ? 'true' : undefined"
            @change="onSwitchChange"
          />
          <span
            aria-hidden="true"
            class="inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-[var(--vp-glisse-hairline)] bg-[var(--vp-glisse-recessed-bg)] p-0.5 transition-colors duration-150 peer-checked:border-sky-500/50 peer-checked:bg-sky-500/25 peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--vp-glisse-focus-ring)] motion-reduce:transition-none dark:peer-checked:border-sky-400/50 dark:peer-checked:bg-sky-400/25"
          >
            <span
              class="size-3.5 rounded-full bg-[var(--vp-glisse-control-bg)] shadow-xs transition-transform duration-150 motion-reduce:transition-none"
              :class="isChecked ? 'translate-x-4 bg-sky-600 dark:bg-sky-300' : 'translate-x-0'"
            />
          </span>
        </span>
        <span
          v-if="props.label"
          class="text-[12.5px] font-medium text-[var(--vp-glisse-text-primary)]"
        >
          {{ props.label }}
        </span>
      </label>
    </template>

    <!-- 标准输入框 / 文本域 / 自定义下拉形态 -->
    <template v-else>
      <label
        v-if="props.label"
        :for="fieldId"
        class="text-[12px] font-medium text-[var(--vp-glisse-text-secondary)]"
      >
        {{ props.label }}
      </label>

      <input
        v-if="props.kind === 'input'"
        :id="fieldId"
        type="text"
        :data-test="props.inputTestId"
        :value="props.modelValue === undefined ? '' : String(props.modelValue)"
        :placeholder="props.placeholder"
        :disabled="props.disabled"
        :aria-invalid="isInvalid ? 'true' : undefined"
        :class="cn(controlBaseClass, 'h-9 px-3')"
        @input="onTextInput"
      />

      <textarea
        v-else-if="props.kind === 'textarea'"
        :id="fieldId"
        :data-test="props.inputTestId"
        :rows="props.rows"
        :value="props.modelValue === undefined ? '' : String(props.modelValue)"
        :placeholder="props.placeholder"
        :disabled="props.disabled"
        :aria-invalid="isInvalid ? 'true' : undefined"
        :class="cn(controlBaseClass, 'resize-y px-3 py-2 leading-relaxed')"
        @input="onTextInput"
      />

      <div v-else class="relative">
        <select
          :id="fieldId"
          :data-test="props.inputTestId"
          :value="props.modelValue === undefined ? '' : String(props.modelValue)"
          :disabled="props.disabled"
          :aria-invalid="isInvalid ? 'true' : undefined"
          :class="
            cn(
              controlBaseClass,
              'vp-glisse-select h-9 cursor-pointer appearance-none pr-8 pl-3',
            )
          "
          @change="onSelectChange"
        >
          <option
            v-if="props.placeholder"
            value=""
            disabled
          >
            {{ props.placeholder }}
          </option>
          <option
            v-for="opt in props.options"
            :key="opt.value"
            :value="opt.value"
            :disabled="opt.disabled"
          >
            {{ opt.label }}
          </option>
        </select>
        <ChevronDown
          :size="14"
          class="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[var(--vp-glisse-text-muted)]"
          aria-hidden="true"
        />
      </div>
    </template>

    <p
      v-if="props.error"
      role="alert"
      class="text-[11.5px] text-rose-600 dark:text-rose-400"
    >
      {{ props.error }}
    </p>
    <p
      v-else-if="props.hint"
      class="text-[11.5px] text-[var(--vp-glisse-text-muted)]"
    >
      {{ props.hint }}
    </p>
  </div>
</template>
