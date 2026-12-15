<script setup lang="ts">
import { computed, ref } from "vue";
import { ArrowLeft, CircleCheck, KeyRound, Loader2, LockKeyhole, Mail, Send } from "lucide-vue-next";

import PublicAuthShell from "@/components/auth/PublicAuthShell.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmPasswordReset, requestPasswordReset } from "@/api/account";

const props = withDefaults(defineProps<{ token?: string }>(), { token: "" });

const email = ref("");
const password = ref("");
const requesting = ref(false);
const confirming = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);

const isConfirmPhase = computed(() => Boolean(props.token));
const MIN_PASSWORD = 8;

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

async function handleRequest() {
  error.value = null;
  message.value = null;
  if (!validEmail(email.value)) {
    error.value = "请输入有效的邮箱地址";
    return;
  }
  requesting.value = true;
  try {
    // 后端恒定响应：不泄漏该邮箱是否已注册
    const result = await requestPasswordReset(email.value.trim());
    message.value = result.message;
  } catch (err) {
    error.value = (err as Error).message || "申请密码重置失败";
  } finally {
    requesting.value = false;
  }
}

async function handleConfirm() {
  error.value = null;
  message.value = null;
  if (password.value.length < MIN_PASSWORD) {
    error.value = `新密码至少 ${MIN_PASSWORD} 位`;
    return;
  }
  confirming.value = true;
  try {
    const result = await confirmPasswordReset({
      token: props.token,
      new_password: password.value,
    });
    message.value = result.message;
    password.value = "";
  } catch (err) {
    error.value = (err as Error).message || "密码重置失败";
  } finally {
    confirming.value = false;
  }
}
</script>

<template>
  <PublicAuthShell variant="split">
    <header class="text-center">
      <p class="text-[11px] font-bold tracking-widest text-cyan-700 uppercase dark:text-cyan-300">
        ACCOUNT RECOVERY · 密码安全重置
      </p>
      <h1 class="mt-1.5 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-50">
        重置密码
      </h1>
      <p class="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
        <template v-if="isConfirmPhase">
          设置新密码后，此前签发的登录令牌会全部失效，需要重新登录。
        </template>
        <template v-else>
          输入注册邮箱，我们会发送重置链接（有效期 24 小时）。
        </template>
      </p>
    </header>

    <div class="mt-6 space-y-4">
      <ErrorBanner :message="error" testid="reset-error" @dismiss="error = null" />

      <Alert
        v-if="message && isConfirmPhase"
        variant="success"
        data-test="reset-success"
      >
        <CircleCheck />
        <span>{{ message }}</span>
      </Alert>
      <Alert v-else-if="message" variant="success" data-test="reset-requested">
        <CircleCheck />
        <span>{{ message }}</span>
      </Alert>

      <form
        v-if="!isConfirmPhase"
        class="space-y-3.5"
        data-test="reset-request-form"
        novalidate
        @submit.prevent="handleRequest"
      >
        <div class="space-y-1.5">
          <Label for="reset-email" class="text-xs font-semibold text-slate-700 dark:text-slate-200">
            注册邮箱
          </Label>
          <div class="relative">
            <Mail
              :size="15"
              class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500 dark:text-slate-400"
              aria-hidden="true"
            />
            <Input
              id="reset-email"
              v-model="email"
              data-test="reset-email"
              type="email"
              autocomplete="email"
              placeholder="researcher@university.edu"
              required
              class="h-11 rounded-xl border-slate-200/90 bg-white/95 pl-10 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:ring-2 focus-visible:ring-sky-400/25 focus-visible:outline-none dark:border-white/12 dark:bg-slate-900/70 dark:text-slate-50 dark:placeholder:text-slate-400"
            />
          </div>
        </div>

        <button
          type="submit"
          data-test="reset-request-submit"
          :disabled="requesting"
          class="vp-cta-btn inline-flex h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl text-xs font-bold disabled:opacity-60 sm:text-sm"
        >
          <Loader2 v-if="requesting" :size="15" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Send v-else :size="15" aria-hidden="true" />
          <span>{{ requesting ? "发送中…" : "发送重置邮件" }}</span>
        </button>
      </form>

      <form
        v-else
        class="space-y-3.5"
        data-test="reset-confirm-form"
        @submit.prevent="handleConfirm"
      >
        <div class="space-y-1.5">
          <Label for="reset-password" class="text-xs font-semibold text-slate-700 dark:text-slate-200">
            新密码（至少 {{ MIN_PASSWORD }} 位）
          </Label>
          <Input
            id="reset-password"
            v-model="password"
            data-test="reset-password"
            type="password"
            :minlength="MIN_PASSWORD"
            autocomplete="new-password"
            placeholder="至少 8 位"
            required
            class="h-11 rounded-xl border-slate-200/90 bg-white/95 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:ring-2 focus-visible:ring-sky-400/25 focus-visible:outline-none dark:border-white/12 dark:bg-slate-900/70 dark:text-slate-50 dark:placeholder:text-slate-400"
          />
        </div>

        <button
          type="submit"
          data-test="reset-confirm-submit"
          :disabled="confirming"
          class="vp-cta-btn inline-flex h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl text-xs font-bold disabled:opacity-60 sm:text-sm"
        >
          <Loader2 v-if="confirming" :size="15" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <KeyRound v-else :size="15" aria-hidden="true" />
          <span>{{ confirming ? "提交中…" : "设置新密码" }}</span>
        </button>
      </form>

      <p v-if="message && isConfirmPhase" class="text-center text-xs">
        <RouterLink
          to="/login"
          data-test="reset-go-login"
          class="font-semibold text-sky-700 underline-offset-4 hover:underline dark:text-sky-300"
        >
          用新密码登录
        </RouterLink>
      </p>
    </div>

    <div class="mt-6 border-t border-slate-200/75 pt-4 text-center dark:border-white/10">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <RouterLink
          to="/login"
          data-test="reset-back-to-login"
          class="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline dark:text-sky-300"
        >
          <ArrowLeft :size="12" aria-hidden="true" />
          <span>返回登录</span>
        </RouterLink>

        <p class="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
          <RouterLink
            to="/privacy"
            data-test="reset-privacy-link"
            class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
          >
            隐私政策
          </RouterLink>
          <span aria-hidden="true">·</span>
          <RouterLink
            to="/terms"
            data-test="reset-terms-link"
            class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
          >
            用户协议
          </RouterLink>
        </p>
      </div>

      <p class="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
        <LockKeyhole :size="12" aria-hidden="true" />
        <span>你的研究数据仅对当前工作空间可见</span>
      </p>
    </div>
  </PublicAuthShell>
</template>
