<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { CircleCheck, Loader2, MailCheck } from "lucide-vue-next";

import ErrorBanner from "@/components/common/ErrorBanner.vue";
import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import ThemeModeMenu from "@/components/common/ThemeModeMenu.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmEmailVerification, requestEmailVerification } from "@/api/account";
import { useAuthStore } from "@/stores/auth";
import { formatDateTime } from "@/utils/task-status";

// 邮箱验证页（Phase 1 P1-C）：
//   - 带 token（从邮件链接进入）→ 自动确认
//   - 无 token → 展示「重发验证邮件」：填邮箱即可，**不需要登录态**
//     （2026-11-13 契约：未验证用户没有 token，旧版要求登录是死锁）
// 样式走 shadcn-vue / Nova 规范（AGENTS.md §6.5）。
//
// ⚠️ 测试契约（不要改）：data-test="verify-error" / "verify-success" /
// "verify-message" / "verify-request"。
const props = withDefaults(defineProps<{ token?: string }>(), { token: "" });

const { t, locale } = useI18n();
const loginRouteName = computed(() => (locale.value === "en" ? "login-en" : "login"));

const auth = useAuthStore();
const router = useRouter();
const confirming = ref(false);
const requesting = ref(false);
/** 失效链接确认失败后，允许切回「重发验证邮件」表单（issue #76：不给死胡同）。 */
const showRequestForm = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
const confirmed = ref(false);
// 登录态下预填当前账号邮箱；未登录时（邮件链接过期场景）留空由用户填写
const email = ref(auth.user?.email ?? "");
/** 已登录且后端返回 email_verified_at 时，直接呈现已验证态，不再误导用户重复发邮件（Issue #56）。 */
const isAlreadyVerified = computed(
  () => !props.token && Boolean(auth.user?.email_verified_at),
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
    error.value = (err as Error).message || t("public.auth.verifyFailed");
  } finally {
    confirming.value = false;
  }
}

async function handleRequest() {
  if (!email.value.trim()) {
    error.value = t("public.auth.verifyEmailRequired");
    return;
  }
  requesting.value = true;
  error.value = null;
  message.value = null;
  try {
    // 响应恒定（防邮箱枚举）：无论该邮箱是否注册，展示同样的成功文案
    const result = await requestEmailVerification(email.value.trim());
    message.value = result.message;
  } catch (err) {
    error.value = (err as Error).message || t("public.auth.verifySendFailed");
  } finally {
    requesting.value = false;
  }
}

/** 失效链接 → 切回「重发验证邮件」表单，并清掉旧的确认失败提示。 */
function openResendForm() {
  error.value = null;
  message.value = null;
  showRequestForm.value = true;
}
</script>

<template>
  <!-- 公共页不在 AppLayout 内，必须自己铺背景并显式声明前景色：
       否则深色主题下标题会继承浅色主题的 --foreground（近黑），对比度掉到 1.06（issue #76）。 -->
  <div class="relative flex min-h-dvh items-start justify-center bg-background px-4 pt-16 pb-10 text-foreground sm:pt-10">
    <div class="absolute top-4 right-4 z-20 flex items-center gap-2 sm:top-6 sm:right-8">
      <LocaleSwitcher variant="pill" placement="bottom-end" test-prefix="auth-locale" />
      <ThemeModeMenu test-prefix="auth-theme-mode" />
    </div>
    <section class="w-full max-w-md rounded-lg border border-border bg-card p-5 text-card-foreground sm:p-6">
      <header class="mb-4">
        <h1 class="text-lg font-semibold tracking-tight text-foreground">{{ t("public.auth.verifyTitle") }}</h1>
        <p class="mt-0.5 text-sm text-muted-foreground">
          {{ t("public.auth.verifySubtitle") }}
        </p>
      </header>

      <ErrorBanner :message="error" testid="verify-error" @dismiss="error = null" />

      <!-- 失效链接的出口（issue #76）：重发验证邮件 / 返回登录，不能只留一条错误提示。
           重发点击后切回下方邮箱表单，复用既有 verify-email-input + verify-request 契约。 -->
      <div
        v-if="props.token && error && !confirmed && !confirming && !showRequestForm"
        class="mb-3 flex flex-wrap items-center gap-2"
      >
        <Button type="button" size="sm" data-test="verify-resend" @click="openResendForm">
          <MailCheck :size="15" aria-hidden="true" />
          <span>{{ t("public.auth.verifyResendBtn") }}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-test="verify-back-login"
          @click="router.push({ name: loginRouteName })"
        >
          {{ t("public.auth.backToLoginPage") }}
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

    <Button
      v-if="confirmed"
      type="button"
      size="sm"
      class="mb-3"
      data-test="verify-next-cta"
      @click="router.push({ name: auth.user ? 'tasks' : loginRouteName })"
    >
      {{ auth.user ? t("public.auth.enterWorkspace") : t("public.auth.goToLogin") }}
    </Button>

    <p v-if="confirming" class="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      <span>{{ t("public.auth.verifyingEmail") }}</span>
    </p>

    <template v-if="isAlreadyVerified">
      <Alert variant="success" class="mb-4" data-test="verify-already-verified">
        <CircleCheck />
        <div class="space-y-0.5">
          <p class="font-medium">{{ t("public.auth.alreadyVerifiedTitle") }}</p>
          <p class="text-xs opacity-90">
            {{ t("public.auth.verifiedAtMeta", { email: auth.user?.email ?? "", time: formatDateTime(auth.user?.email_verified_at) }) }}
          </p>
        </div>
      </Alert>
      <Button
        type="button"
        variant="secondary"
        data-test="verify-back-tasks"
        @click="router.push({ name: 'tasks' })"
      >
        {{ t("public.auth.backToWorkspace") }}
      </Button>
    </template>

    <template v-else-if="!props.token || showRequestForm">
      <div class="mb-3 space-y-1.5">
        <Label for="verify-email">{{ t("public.auth.resetEmailLabel") }}</Label>
        <Input
          id="verify-email"
          v-model="email"
          type="email"
          :placeholder="t('public.auth.verifyEmailPlaceholder')"
          autocomplete="email"
          data-test="verify-email-input"
        />
      </div>

      <Button
        type="button"
        data-test="verify-request"
        :disabled="requesting"
        @click="handleRequest"
      >
        <Loader2 v-if="requesting" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <MailCheck v-else :size="15" aria-hidden="true" />
        <span>{{ requesting ? t("public.auth.sendingCode") : t("public.auth.resendVerifyShort") }}</span>
      </Button>
    </template>
    </section>
  </div>
</template>
