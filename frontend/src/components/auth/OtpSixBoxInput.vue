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
const focusedIndex = ref<number | null>(null);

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

function getBoxClass(digit: string, idx: number): string {
  if (focusedIndex.value === idx) {
    return "border-[1.5px] border-solid border-[#38BDF8] bg-[radial-gradient(circle_at_center,rgba(56,189,248,0.16)_0%,rgba(255,255,255,0.92)_100%)] text-slate-900 shadow-[0_0_0_2px_rgba(56,189,248,0.25),0_8px_22px_-2px_rgba(56,189,248,0.55),inset_0_0_16px_rgba(56,189,248,0.24)] dark:bg-[radial-gradient(circle_at_center,rgba(56,189,248,0.20)_0%,rgba(24,38,60,0.92)_100%)] dark:text-white";
  }
  if (digit) {
    return "border border-solid border-transparent bg-white/90 text-slate-900 shadow-xs dark:border-transparent dark:bg-[#253146]/90 dark:text-white dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.15),0_4px_10px_rgba(0,0,0,0.35)]";
  }
  return "border-[1.5px] border-dashed border-slate-300/85 bg-white/30 text-slate-900 dark:border-white/20 dark:bg-white/[0.02] dark:text-white";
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

    <!-- 6 枚物理毛玻璃晶格：非空与聚焦升级为立体水晶键帽，空置保持 1.5px 虚线 + 6px 实心圆点 -->
    <div class="grid grid-cols-6 gap-1.5 sm:gap-2.5" role="group" aria-label="6 位邮箱验证码">
      <div
        v-for="(digit, idx) in digits"
        :key="idx"
        :data-vp-glass="digit || focusedIndex === idx ? 'along' : undefined"
        :data-vp-interactive="digit || focusedIndex === idx ? '' : undefined"
        :class="[
          'relative min-w-0 rounded-[12px]',
          digit || focusedIndex === idx ? 'vp-otp-keycap' : '',
        ]"
      >
        <span
          v-if="!digit && focusedIndex !== idx"
          data-test="otp-empty-dot"
          aria-hidden="true"
          class="pointer-events-none absolute top-1/2 left-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-400/75 dark:bg-slate-400/60"
        />
        <input
          :ref="(el) => setRef(idx, el)"
          :data-test="`otp-digit-${idx}`"
          :value="digit"
          :disabled="disabled"
          type="text"
          inputmode="numeric"
          maxlength="1"
          :aria-label="`第 ${idx + 1} 位验证码`"
          class="h-12 w-full rounded-[12px] text-center font-mono text-xl font-extrabold caret-cyan-500 tabular-nums transition-all focus:outline-none focus-visible:outline-none disabled:opacity-55 sm:h-[64px] sm:text-[26px] dark:caret-cyan-300"
          :class="getBoxClass(digit, idx)"
          @focus="focusedIndex = idx"
          @blur="if (focusedIndex === idx) focusedIndex = null;"
          @input="onBoxInput(idx, $event)"
          @keydown="onBoxKeyDown(idx, $event)"
          @paste.prevent="onBoxPaste"
        />
      </div>
    </div>
  </div>
</template>
