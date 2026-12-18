<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { getActivePinia } from "pinia";
import { ArrowLeft, CircleCheck, Eye, EyeOff, KeyRound, Loader2, LockKeyhole, Send } from "lucide-vue-next";

import AuthBrandPanel from "@/components/auth/AuthBrandPanel.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import ThemeModeMenu from "@/components/common/ThemeModeMenu.vue";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmPasswordReset, requestPasswordReset } from "@/api/account";
import { resolvePublicLocalePath, type AppLocale } from "@/i18n";

// 密码重置页（Phase 1 P1-C；Issue #39 统一至登录页双栏品牌版式与主色）：
//   - 无 token（从登录页「忘记密码」进入）→ 申请阶段：填邮箱
//   - 有 token（从邮件链接进入）→ 确认阶段：设新密码
const props = withDefaults(defineProps<{ token?: string }>(), { token: "" });

const { t, locale } = useI18n();
// 仅在存在 Pinia 实例时渲染 LocaleSwitcher（兼容未注入 Pinia 的历史单测）
const hasActivePinia = Boolean(getActivePinia());

function resolvePath(path: string): string {
  return resolvePublicLocalePath(path, locale.value as AppLocale) ?? path;
}

const email = ref("");
const password = ref("");
const showPassword = ref(false);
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
    error.value = t("public.auth.resetEmailInvalid");
    return;
  }
  requesting.value = true;
  try {
    // 后端恒定响应：不泄漏该邮箱是否已注册
    const result = await requestPasswordReset(email.value.trim());
    message.value = result.message;
  } catch (err) {
    error.value = (err as Error).message || t("public.auth.resetRequestFailed");
  } finally {
    requesting.value = false;
  }
}

async function handleConfirm() {
  error.value = null;
  message.value = null;
  if (password.value.length < MIN_PASSWORD) {
    error.value = t("public.auth.resetPasswordTooShort", { min: MIN_PASSWORD });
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
    showPassword.value = false;
  } catch (err) {
    error.value = (err as Error).message || t("public.auth.resetConfirmFailed");
  } finally {
    confirming.value = false;
  }
}
</script>

<template>
  <!-- 与登录/注册页共用双栏品牌版式、全宽深绿主按钮与留白节奏（Issue #39） -->
  <div class="grid min-h-dvh bg-background text-foreground lg:grid-cols-[1.05fr_1fr]">
    <AuthBrandPanel heading-tag="p" />

    <section class="relative flex items-center justify-center bg-background px-4 py-10 sm:px-8">
      <div class="absolute top-4 right-4 z-20 flex items-center gap-2 sm:top-6 sm:right-8">
        <LocaleSwitcher
          v-if="hasActivePinia"
          variant="pill"
          placement="bottom-end"
          test-prefix="auth-locale"
        />
        <ThemeModeMenu test-prefix="auth-theme-mode" />
      </div>
      <div class="w-full max-w-[22rem]">
        <div class="mb-6 flex items-center justify-between gap-4 pr-36 lg:hidden">
          <RouterLink
            :to="resolvePath('/')"
            :aria-label="t('public.auth.homeAria')"
            class="flex w-fit items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[#0F4C3A] dark:focus-visible:ring-ring"
          >
            <img src="/logo.svg" alt="" aria-hidden="true" class="size-7" />
            <span class="text-sm font-semibold tracking-tight">VeriPaper</span>
          </RouterLink>
        </div>

        <header>
          <h1 class="text-xl font-semibold tracking-tight text-foreground">{{ t("public.auth.resetTitle") }}</h1>
          <p class="mt-1 text-xs leading-relaxed text-muted-foreground">
            <template v-if="isConfirmPhase">
              {{ t("public.auth.resetConfirmHint") }}
            </template>
            <template v-else>
              {{ t("public.auth.resetSubtitle") }}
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
            class="flex flex-col gap-3.5"
            data-test="reset-request-form"
            novalidate
            @submit.prevent="handleRequest"
          >
            <!-- 申请阶段 -->
            <div class="grid gap-1.5">
              <Label for="reset-email" class="text-xs">{{ t("public.auth.resetEmailLabel") }}</Label>
              <Input
                id="reset-email"
                v-model="email"
                data-test="reset-email"
                type="email"
                autocomplete="email"
                :placeholder="t('public.auth.emailPlaceholder')"
                required
                class="h-10 rounded-lg border-neutral-200 focus-visible:border-[#0F4C3A] focus-visible:ring-1 focus-visible:ring-[#0F4C3A]/20 focus-visible:outline-none dark:border-input dark:focus-visible:border-ring dark:focus-visible:ring-ring/20"
              />
            </div>
            <Button
              type="submit"
              data-test="reset-request-submit"
              :disabled="requesting"
              class="h-10 w-full rounded-lg bg-[#0F4C3A] text-white hover:bg-[#135D47] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
            >
              <Loader2 v-if="requesting" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <Send v-else :size="15" aria-hidden="true" />
              <span>{{ requesting ? t("public.auth.sendingCode") : t("public.auth.sendResetLink") }}</span>
            </Button>
          </form>

          <form
            v-else
            class="flex flex-col gap-3.5"
            data-test="reset-confirm-form"
            @submit.prevent="handleConfirm"
          >
            <!-- 确认阶段 -->
            <div class="grid gap-1.5">
              <Label for="reset-password" class="text-xs">{{ t("public.auth.newPasswordLabel", { min: MIN_PASSWORD }) }}</Label>
              <div class="relative">
                <Input
                  id="reset-password"
                  v-model="password"
                  data-test="reset-password"
                  :type="showPassword ? 'text' : 'password'"
                  :minlength="MIN_PASSWORD"
                  autocomplete="new-password"
                  :placeholder="t('public.auth.newPasswordPlaceholder', { min: MIN_PASSWORD })"
                  required
                  class="h-10 rounded-lg border-neutral-200 pr-10 focus-visible:border-[#0F4C3A] focus-visible:ring-1 focus-visible:ring-[#0F4C3A]/20 focus-visible:outline-none dark:border-input dark:focus-visible:border-ring dark:focus-visible:ring-ring/20"
                />
                <button
                  type="button"
                  data-test="reset-password-visibility-toggle"
                  :aria-label="showPassword ? t('public.auth.hidePassword') : t('public.auth.showPassword')"
                  :aria-pressed="showPassword"
                  :title="showPassword ? t('public.auth.hidePassword') : t('public.auth.showPassword')"
                  class="absolute inset-y-0 right-0 inline-flex w-10 cursor-pointer items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F4C3A] dark:focus-visible:ring-ring"
                  @click="showPassword = !showPassword"
                >
                  <EyeOff v-if="showPassword" :size="16" aria-hidden="true" />
                  <Eye v-else :size="16" aria-hidden="true" />
                </button>
              </div>
            </div>
            <Button
              type="submit"
              data-test="reset-confirm-submit"
              :disabled="confirming"
              class="h-10 w-full rounded-lg bg-[#0F4C3A] text-white hover:bg-[#135D47] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
            >
              <Loader2 v-if="confirming" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <KeyRound v-else :size="15" aria-hidden="true" />
              <span>{{ confirming ? t("public.auth.submitting") : t("public.auth.confirmResetBtn") }}</span>
            </Button>
          </form>

          <p v-if="message && isConfirmPhase" class="text-center text-xs">
            <!-- 重置成功后直接给下一步：此前用户要自己想起再回 /login -->
            <RouterLink
              :to="resolvePath('/login')"
              data-test="reset-go-login"
              class="font-medium text-[#0F4C3A] underline-offset-4 hover:underline dark:text-primary"
            >
              {{ t("public.auth.signInWithNewPassword") }}
            </RouterLink>
          </p>
        </div>

        <div class="mt-6 border-t border-border pt-4 text-center">
          <RouterLink
            :to="resolvePath('/login')"
            data-test="reset-back-to-login"
            class="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft :size="12" aria-hidden="true" />
            {{ t("public.auth.backToLoginShort") }}
          </RouterLink>
          <p class="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
            <LockKeyhole :size="12" aria-hidden="true" />
            {{ t("public.auth.workspaceScopedNote") }}
          </p>
          <p class="mt-2 flex items-center justify-center gap-3 text-[11px] text-muted-foreground">
            <RouterLink
              :to="resolvePath('/privacy')"
              data-test="reset-privacy-link"
              class="underline-offset-4 hover:text-foreground hover:underline"
            >
              {{ t("public.landing.footer.privacy") }}
            </RouterLink>
            <span aria-hidden="true">·</span>
            <RouterLink
              :to="resolvePath('/terms')"
              data-test="reset-terms-link"
              class="underline-offset-4 hover:text-foreground hover:underline"
            >
              {{ t("public.landing.footer.terms") }}
            </RouterLink>
          </p>
        </div>
      </div>
    </section>
  </div>
</template>
