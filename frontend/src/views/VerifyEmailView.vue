<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { CircleCheck, Loader2, Mail, MailCheck } from "lucide-vue-next";

import PublicAuthShell from "@/components/auth/PublicAuthShell.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmEmailVerification, requestEmailVerification } from "@/api/account";
import { useAuthStore } from "@/stores/auth";
import { formatDateTime } from "@/utils/task-status";

const props = withDefaults(defineProps<{ token?: string }>(), { token: "" });

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const confirming = ref(false);
const requesting = ref(false);
/** 失效链接确认失败后，允许切回「重发验证邮件」表单（issue #76：不给死胡同）。 */
const showRequestForm = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const confirmed = ref(false);
const email = ref(auth.user?.email ?? "");
const isAlreadyVerified = computed(
  () => !props.token && Boolean(auth.user?.email_verified_at),
);
const isWorkspaceEmbedded = computed(
  () => route?.name === "account-verify" || route?.path === "/account/verify",
);

onMounted(() => {
  if (props.token) {
    void handleConfirm();
  }
});

async function handleConfirm() {
  confirming.value = true;
  error.value = null;
  try {
    const result = await confirmEmailVerification(props.token);
    message.value = result.message;
    confirmed.value = true;
  } catch (err) {
    error.value = (err as Error).message || "邮箱验证失败";
  } finally {
    confirming.value = false;
  }
}

async function handleRequest() {
  if (!email.value.trim()) {
    error.value = "请先填写注册时的邮箱";
    return;
  }
  requesting.value = true;
  error.value = null;
  message.value = null;
  try {
    const result = await requestEmailVerification(email.value.trim());
    message.value = result.message;
  } catch (err) {
    error.value = (err as Error).message || "发送验证邮件失败";
  } finally {
    requesting.value = false;
  }
}

function openResendForm() {
  error.value = null;
  message.value = null;
  showRequestForm.value = true;
}
</script>

<template>
  <component
    :is="isWorkspaceEmbedded ? 'div' : PublicAuthShell"
    v-bind="isWorkspaceEmbedded ? { class: 'mx-auto w-full max-w-lg px-4 py-8' } : { variant: 'compact' }"
  >
    <section
      :class="isWorkspaceEmbedded ? 'vp-glass-tray p-6 text-slate-900 sm:p-7 dark:text-slate-50' : ''"
    >
      <header class="mb-4">
        <p class="text-[11px] font-bold tracking-widest text-cyan-700 uppercase dark:text-cyan-300">
          EMAIL VERIFICATION · 邮箱安全确认
        </p>
        <h1 class="mt-1.5 text-xl font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
          邮箱验证
        </h1>
        <p class="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          验证邮箱后即可完整使用账号功能。邮件里的链接有效期 24 小时，过期可重新发送。
        </p>
      </header>

      <ErrorBanner :message="error" testid="verify-error" @dismiss="error = null" />

      <div
        v-if="props.token && error && !confirmed && !confirming && !showRequestForm"
        class="mb-3 flex flex-wrap items-center gap-2"
      >
        <button
          type="button"
          data-test="verify-resend"
          class="vp-cta-btn inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold"
          @click="openResendForm"
        >
          <MailCheck :size="15" aria-hidden="true" />
          <span>重新发送验证邮件</span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-test="verify-back-login"
          @click="router.push({ name: 'login' })"
        >
          返回登录页
        </Button>
      </div>

      <Alert
        v-if="message && confirmed"
        variant="success"
        class="mb-3"
        data-test="verify-success"
      >
        <CircleCheck />
        <span>{{ message }}</span>
      </Alert>
      <Alert v-else-if="message" variant="success" class="mb-3" data-test="verify-message">
        <CircleCheck />
        <span>{{ message }}</span>
      </Alert>

      <button
        v-if="confirmed"
        type="button"
        data-test="verify-next-cta"
        class="vp-cta-btn mb-3 inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl px-4 text-xs font-semibold"
        @click="router.push({ name: auth.user ? 'tasks' : 'login' })"
      >
        {{ auth.user ? "进入工作台" : "前往登录" }}
      </button>

      <p
        v-if="confirming"
        class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300"
      >
        <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <span>正在验证…</span>
      </p>

      <template v-if="isAlreadyVerified">
        <Alert variant="success" class="mb-4" data-test="verify-already-verified">
          <CircleCheck />
          <div class="space-y-0.5">
            <p class="font-medium">当前邮箱已通过验证</p>
            <p class="text-xs">
              {{ auth.user?.email }} · 验证于 {{ formatDateTime(auth.user?.email_verified_at) }}
            </p>
          </div>
        </Alert>
        <Button
          type="button"
          variant="secondary"
          data-test="verify-back-tasks"
          @click="router.push({ name: 'tasks' })"
        >
          返回工作台
        </Button>
      </template>

      <template v-else-if="!props.token || showRequestForm">
        <div class="mb-3.5 space-y-1.5">
          <Label for="verify-email" class="text-xs font-semibold text-slate-700 dark:text-slate-200">
            注册邮箱
          </Label>
          <div class="relative">
            <Mail
              :size="15"
              class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500 dark:text-slate-400"
              aria-hidden="true"
            />
            <Input
              id="verify-email"
              v-model="email"
              type="email"
              placeholder="researcher@university.edu"
              autocomplete="email"
              data-test="verify-email-input"
              class="h-11 rounded-xl border-slate-200/90 bg-white/95 pl-10 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:ring-2 focus-visible:ring-sky-400/25 focus-visible:outline-none dark:border-white/12 dark:bg-slate-900/70 dark:text-slate-50 dark:placeholder:text-slate-400"
            />
          </div>
        </div>

        <button
          type="button"
          data-test="verify-request"
          :disabled="requesting"
          class="vp-cta-btn inline-flex h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl text-xs font-bold disabled:opacity-60"
          @click="handleRequest"
        >
          <Loader2 v-if="requesting" :size="15" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <MailCheck v-else :size="15" aria-hidden="true" />
          <span>{{ requesting ? "发送中…" : "重发验证邮件" }}</span>
        </button>
      </template>
    </section>
  </component>
</template>
