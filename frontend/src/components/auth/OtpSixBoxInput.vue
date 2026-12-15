<script setup lang="ts">
import { computed, ref } from "vue";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    disabled?: boolean;
    id?: string;
  }>(),
  {
    disabled: false,
    id: "otp-code",
  },
);

const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
}>();

const inputRefs = ref<(HTMLInputElement | null)[]>([]);

const digits = computed(() =>
  Array.from({ length: 6 }, (_, index) => props.modelValue[index] ?? ""),
);

function normalizeDigits(raw: string): string {
  return raw.replace(/\D+/g, "").slice(0, 6);
}

function focusIndex(index: number): void {
  const clamped = Math.max(0, Math.min(5, index));
  inputRefs.value[clamped]?.focus();
}

function setRef(index: number, el: unknown): void {
  inputRefs.value[index] = el instanceof HTMLInputElement ? el : null;
}

function onHiddenInput(event: Event): void {
  const target = event.target as HTMLInputElement;
  emit("update:modelValue", normalizeDigits(target.value));
}

function onBoxInput(index: number, event: Event): void {
  const target = event.target as HTMLInputElement;
  const cleaned = target.value.replace(/\D+/g, "");

  if (cleaned.length > 1) {
    const pasted = cleaned.slice(0, 6);
    emit("update:modelValue", pasted);
    focusIndex(Math.min(5, pasted.length));
    return;
  }

  const next = [...digits.value];
  next[index] = cleaned;
  // 若中间格空缺导致直接输入后续格，顺次压缩保持纯数字串合法
  const merged = next.join("").slice(0, 6);
  target.value = cleaned;
  emit("update:modelValue", merged);

  if (cleaned && index < 5) {
    focusIndex(index + 1);
  }
}

function onBoxKeyDown(index: number, event: KeyboardEvent): void {
  if (event.key === "Backspace") {
    const current = digits.value[index];
    if (current) {
      event.preventDefault();
      const next = [...digits.value];
      next[index] = "";
      emit("update:modelValue", next.join(""));
      return;
    }
    if (index > 0) {
      event.preventDefault();
      const next = [...digits.value];
      next[index - 1] = "";
      emit("update:modelValue", next.join(""));
      focusIndex(index - 1);
    }
    return;
  }
  if (event.key === "ArrowLeft" && index > 0) {
    event.preventDefault();
    focusIndex(index - 1);
  } else if (event.key === "ArrowRight" && index < 5) {
    event.preventDefault();
    focusIndex(index + 1);
  }
}

function onBoxPaste(event: ClipboardEvent): void {
  const pasted = normalizeDigits(event.clipboardData?.getData("text") ?? "");
  if (!pasted) return;
  emit("update:modelValue", pasted);
  focusIndex(Math.min(5, pasted.length));
}
</script>

<template>
  <div>
    <!-- 隐藏主输入：兼顾单测 setValue("123456") 与浏览器 one-time-code 自动填充 -->
    <input
      :id="id"
      :value="modelValue"
      data-test="otp-code-input"
      type="text"
      inputmode="numeric"
      autocomplete="one-time-code"
      maxlength="6"
      :disabled="disabled"
      class="sr-only"
      tabindex="-1"
      aria-hidden="true"
      @input="onHiddenInput"
    />

    <!-- 6 枚物理毛玻璃晶格：实线已填 / 青蓝发光聚焦 / 虚线待填空槽 -->
    <div class="grid grid-cols-6 gap-2 sm:gap-2.5" role="group" aria-label="6 位邮箱验证码">
      <input
        v-for="(digit, idx) in digits"
        :key="idx"
        :ref="(el) => setRef(idx, el)"
        :data-test="`otp-digit-${idx}`"
        :value="digit"
        :disabled="disabled"
        type="text"
        inputmode="numeric"
        maxlength="1"
        placeholder="·"
        :aria-label="`第 ${idx + 1} 位验证码`"
        class="h-13 w-full rounded-[13px] border text-center font-mono text-xl font-extrabold caret-cyan-500 tabular-nums transition-all focus:border-solid focus:border-cyan-400 focus:bg-white focus:ring-2 focus:ring-cyan-400/35 focus:shadow-[0_0_22px_-2px_rgba(34,211,238,0.52),inset_0_0_12px_rgba(34,211,238,0.16)] focus:placeholder:text-transparent focus:outline-none disabled:opacity-55 sm:h-14 sm:text-2xl dark:caret-cyan-300 dark:focus:border-cyan-400 dark:focus:bg-slate-800/95"
        :class="
          digit
            ? 'border-solid border-slate-300/95 bg-white/95 text-slate-900 shadow-xs dark:border-white/22 dark:bg-slate-800/85 dark:text-white'
            : 'border-dashed border-slate-300/85 bg-slate-100/50 text-slate-900 placeholder:text-slate-400 dark:border-white/18 dark:bg-slate-900/40 dark:text-white dark:placeholder:text-slate-500'
        "
        @input="onBoxInput(idx, $event)"
        @keydown="onBoxKeyDown(idx, $event)"
        @paste.prevent="onBoxPaste"
      />
    </div>
  </div>
</template>
