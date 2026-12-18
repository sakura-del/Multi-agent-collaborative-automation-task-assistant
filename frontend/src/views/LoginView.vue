<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import {
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  Github,
  KeyRound,
  Loader2,
  LockKeyhole,
  MailCheck,
} from "lucide-vue-next";

import AuthBrandPanel from "@/components/auth/AuthBrandPanel.vue";
import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import ThemeModeMenu from "@/components/common/ThemeModeMenu.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { authApi } from "@/api/auth";
import { trackEvent } from "@/api/growth";
import { resolvePublicLocalePath, type AppLocale } from "@/i18n";
import { useAuthStore } from "@/stores/auth";

const { t, locale } = useI18n();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

function resolvePath(path: string): string {
  return resolvePublicLocalePath(path, locale.value as AppLocale) ?? path;
}

type AuthStep = "email" | "code" | "password";

const step = ref<AuthStep>(route.query.mode === "password" ? "password" : "email");
const otpEmail = ref("");
const otpCode = ref("");
const cooldown = ref(0);
let cooldownTimer: ReturnType<typeof setInterval> | null = null;

// 密码兜底登录（保留给管理员或老账号）
const account = ref("");
const password = ref("");
const showPassword = ref(false);

const loading = ref(false);
const magicChecking = ref(false);
const errorMessage = ref("");
const statusMessage = ref("");

const isRegisterRoute = computed(() => route.name === "register" || route.name === "register-en");

const heading = computed(() => {
  if (step.value === "code") {
    return {
      title: t("public.auth.codeStepTitle"),
      hint: t("public.auth.codeStepHint", { email: otpEmail.value }),
    };
  }
  if (step.value === "password") {
    return {
      title: t("public.auth.passwordStepTitle"),
      hint: t("public.auth.passwordStepHint"),
    };
  }
  if (isRegisterRoute.value) {
    return {
      title: t("public.auth.registerTitle"),
      hint: t("public.auth.registerHint"),
    };
  }
  return {
    title: t("public.auth.loginTitle"),
    hint: t("public.auth.loginSubtitle"),
  };
});

function startCooldown(seconds: number) {
  cooldown.value = Math.max(0, seconds);
  if (cooldownTimer) clearInterval(cooldownTimer);
  if (cooldown.value <= 0) return;
  cooldownTimer = setInterval(() => {
    cooldown.value = Math.max(0, cooldown.value - 1);
    if (cooldown.value === 0 && cooldownTimer) {
      clearInterval(cooldownTimer);
      cooldownTimer = null;
    }
  }, 1000);
}

async function redirectAfterAuth() {
  const redirect = route.query.redirect;
  await router.push(typeof redirect === "string" && redirect.startsWith("/") ? redirect : { name: "tasks" });
}

async function handleSendOtp() {
  const email = otpEmail.value.trim();
  if (!email) return;
  loading.value = true;
  errorMessage.value = "";
  statusMessage.value = "";
  try {
    const res = await authApi.requestEmailOtp(email);
    otpEmail.value = email;
    otpCode.value = "";
    step.value = "code";
    statusMessage.value = res.message;
    startCooldown(res.cooldown_seconds || 60);
  } catch (error) {
    errorMessage.value = (error as Error).message || t("public.auth.otpSendFailed");
  } finally {
    loading.value = false;
  }
}

async function handleVerifyOtp() {
  const code = otpCode.value.trim();
  if (!code) return;
  loading.value = true;
  errorMessage.value = "";
  try {
    await auth.loginWithEmailOtp(otpEmail.value, code);
    trackEvent("auth_success", { method: "email_otp", is_new_user: auth.justRegistered });
    await redirectAfterAuth();
  } catch (error) {
    errorMessage.value = (error as Error).message || t("public.auth.otpVerifyFailed");
  } finally {
    loading.value = false;
  }
}

async function handleResendOtp() {
  if (cooldown.value > 0 || loading.value) return;
  await handleSendOtp();
}

async function handlePasswordLogin() {
  loading.value = true;
  errorMessage.value = "";
  try {
    await auth.login({ account: account.value, password: password.value });
    // Issue #168 渠道漏斗：账号密码是主要登录路径，必须上报 auth_success，
    // 否则 /admin/console 渠道拆分里的「注册用户」列恒为 0（实测发现）。
    trackEvent("auth_success", { method: "password", is_new_user: auth.justRegistered });
    await redirectAfterAuth();
  } catch (error) {
    errorMessage.value = (error as Error).message || t("public.auth.passwordLoginFailed");
  } finally {
    loading.value = false;
  }
}

function switchStep(next: AuthStep) {
  errorMessage.value = "";
  statusMessage.value = "";
  showPassword.value = false;
  step.value = next;
}

const googleAuthUrl = computed(() => authApi.getOAuthAuthorizeUrl("google"));
const githubAuthUrl = computed(() => authApi.getOAuthAuthorizeUrl("github"));

onMounted(async () => {
  if (isRegisterRoute.value) {
    trackEvent("register_view");
  }
  const oauthErr = typeof route.query.oauth_error === "string" ? route.query.oauth_error.trim() : "";
  if (oauthErr) {
    errorMessage.value = oauthErr;
  }

  const magic = typeof route.query.magic_token === "string" ? route.query.magic_token.trim() : "";
  if (!magic) return;
  magicChecking.value = true;
  errorMessage.value = "";
  try {
    await auth.loginWithMagicToken(magic);
    trackEvent("auth_success", { method: "magic_link", is_new_user: auth.justRegistered });
    await redirectAfterAuth();
  } catch (error) {
    errorMessage.value = (error as Error).message || t("public.auth.magicInvalid");
  } finally {
    magicChecking.value = false;
  }
});

onBeforeUnmount(() => {
  if (cooldownTimer) {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
});
</script>

<template>
  <div class="grid min-h-dvh bg-background text-foreground lg:grid-cols-[1.05fr_1fr]">
    <AuthBrandPanel heading-tag="p" />

    <!-- 右侧：极简邮箱验证码 / 一键链接登录注册一体流 -->
    <section class="relative flex items-center justify-center bg-background px-4 py-10 sm:px-8">
      <div class="absolute top-4 right-4 z-20 flex items-center gap-2 sm:top-6 sm:right-8">
        <LocaleSwitcher variant="pill" placement="bottom-end" test-prefix="auth-locale" />
        <ThemeModeMenu test-prefix="auth-theme-mode" />
      </div>
      <div class="w-full max-w-[22rem]">
        <div class="mb-6 pr-36 lg:hidden">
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
          <h1
            data-test="auth-title"
            class="text-xl font-semibold tracking-tight text-foreground"
          >
            {{ heading.title }}
          </h1>
          <p data-test="auth-hint" class="mt-1 text-xs leading-relaxed text-muted-foreground">
            {{ heading.hint }}
          </p>
          <div
            v-if="step === 'email'"
            data-test="auth-unified-callout"
            class="mt-3 flex items-center justify-between gap-2 rounded-lg border border-[#0F4C3A]/15 bg-[#0F4C3A]/[0.04] px-3 py-2 text-[11px] text-[#374151] dark:border-primary/25 dark:bg-primary/10 dark:text-muted-foreground"
          >
            <span>
              {{
                isRegisterRoute
                  ? t("public.auth.registerCallout")
                  : t("public.auth.loginCallout")
              }}
            </span>
            <RouterLink
              v-if="isRegisterRoute"
              :to="resolvePath('/login')"
              data-test="auth-switch-login"
              class="shrink-0 font-semibold text-[#0F4C3A] underline-offset-4 hover:underline dark:text-primary"
            >
              {{ t("public.auth.existingAccountLogin") }}
            </RouterLink>
            <RouterLink
              v-else
              :to="resolvePath('/demo')"
              data-test="auth-try-demo"
              class="shrink-0 font-semibold text-[#0F4C3A] underline-offset-4 hover:underline dark:text-primary"
            >
              {{ t("public.auth.viewDemo") }}
            </RouterLink>
          </div>
        </header>

        <div
          v-if="magicChecking"
          data-test="magic-checking"
          class="mt-6 flex items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-4 py-5 text-sm text-muted-foreground"
        >
          <!-- Magic Link 自动核验态 -->
          <Loader2 class="size-4 animate-spin text-[#0F4C3A] dark:text-primary motion-reduce:animate-none" aria-hidden="true" />
          <span>{{ t("public.auth.magicChecking") }}</span>
        </div>

        <div v-else-if="step === 'email'" class="mt-6 space-y-4">
          <!-- Step 1：OAuth 一键登录 + 单输入框邮箱登录注册一体流 -->
          <div class="grid gap-2">
            <a
              :href="googleAuthUrl"
              data-test="oauth-google-btn"
              class="inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-lg border border-neutral-200 bg-card px-4 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-[#0F4C3A] dark:border-input dark:focus-visible:outline-ring"
            >
              <svg class="size-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29a11.98 11.98 0 0 0 0 10.76l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              <span>{{ t("public.auth.continueGoogle") }}</span>
            </a>

            <a
              :href="githubAuthUrl"
              data-test="oauth-github-btn"
              class="inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-lg border border-neutral-200 bg-card px-4 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-[#0F4C3A] dark:border-input dark:focus-visible:outline-ring"
            >
              <Github :size="15" aria-hidden="true" />
              <span>{{ t("public.auth.continueGithub") }}</span>
            </a>
          </div>

          <div class="relative flex items-center py-0.5">
            <div class="h-px flex-1 bg-border" />
            <span class="px-3 text-[11px] text-muted-foreground">{{ t("public.auth.orEmail") }}</span>
            <div class="h-px flex-1 bg-border" />
          </div>

          <form class="flex flex-col gap-3.5" @submit.prevent="handleSendOtp">
            <div class="grid gap-1.5">
              <Label for="otp-email" class="text-xs">{{ t("public.auth.emailLabel") }}</Label>
              <Input
                id="otp-email"
                v-model="otpEmail"
                data-test="otp-email-input"
                type="email"
                required
                autocomplete="email"
                :placeholder="t('public.auth.emailPlaceholder')"
                class="h-10 rounded-lg border-neutral-200 focus-visible:border-[#0F4C3A] focus-visible:ring-1 focus-visible:ring-[#0F4C3A]/20 focus-visible:outline-none dark:border-input dark:focus-visible:border-ring dark:focus-visible:ring-ring/20"
              />
            </div>

            <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />

            <Button
              type="submit"
              data-test="otp-send-btn"
              :disabled="loading"
              class="h-10 w-full rounded-lg bg-[#0F4C3A] text-white hover:bg-[#135D47] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
            >
              <Loader2 v-if="loading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <span>{{ loading ? t("public.auth.sendingCode") : t("public.auth.sendCode") }}</span>
              <ArrowRight v-if="!loading" :size="14" aria-hidden="true" />
            </Button>
          </form>
        </div>

        <form
          v-else-if="step === 'code'"
          class="mt-6 flex flex-col gap-3.5"
          @submit.prevent="handleVerifyOtp"
        >
          <!-- Step 2：输入 6 位验证码 -->
          <div
            v-if="statusMessage"
            data-test="otp-sent-notice"
            class="flex items-start gap-2 rounded-lg border border-[#0F4C3A]/20 bg-[#0F4C3A]/[0.05] px-3 py-2.5 text-xs text-[#0F4C3A] dark:border-success/30 dark:bg-success/10 dark:text-success"
          >
            <MailCheck :size="14" class="mt-0.5 shrink-0" aria-hidden="true" />
            <div class="space-y-1">
              <p>{{ statusMessage }}</p>
              <p data-test="otp-spam-hint" class="text-[11px] leading-relaxed opacity-80">
                {{ t("public.auth.spamHint") }}
              </p>
            </div>
          </div>

          <div class="grid gap-1.5">
            <Label for="otp-code" class="text-xs">{{ t("public.auth.codeLabel") }}</Label>
            <Input
              id="otp-code"
              v-model="otpCode"
              data-test="otp-code-input"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              required
              minlength="6"
              maxlength="6"
              :placeholder="t('public.auth.codePlaceholder')"
              class="h-10 rounded-lg border-neutral-200 font-mono text-base tracking-[0.35em] focus-visible:border-[#0F4C3A] focus-visible:ring-1 focus-visible:ring-[#0F4C3A]/20 focus-visible:outline-none dark:border-input dark:focus-visible:border-ring dark:focus-visible:ring-ring/20"
            />
          </div>

          <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />

          <Button
            type="submit"
            data-test="otp-verify-btn"
            :disabled="loading"
            class="h-10 w-full rounded-lg bg-[#0F4C3A] text-white hover:bg-[#135D47] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
          >
            <Loader2 v-if="loading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span>{{ loading ? t("public.auth.verifying") : t("public.auth.verifyAndSignIn") }}</span>
            <ArrowRight v-if="!loading" :size="14" aria-hidden="true" />
          </Button>

          <div class="flex items-center justify-between text-xs">
            <button
              type="button"
              data-test="otp-change-email"
              class="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              @click="switchStep('email')"
            >
              <ArrowLeft :size="12" aria-hidden="true" />
              {{ t("public.auth.changeEmail") }}
            </button>
            <button
              type="button"
              data-test="otp-resend-btn"
              :disabled="cooldown > 0 || loading"
              class="min-w-[6.5rem] text-right tabular-nums text-muted-foreground hover:text-foreground disabled:opacity-50"
              @click="handleResendOtp"
            >
              {{ cooldown > 0 ? t("public.auth.resendWait", { s: cooldown }) : t("public.auth.resendCode") }}
            </button>
          </div>
        </form>

        <form
          v-else
          class="mt-6 flex flex-col gap-3.5"
          @submit.prevent="handlePasswordLogin"
        >
          <!-- 密码登录兜底（兼容管理员或老密码账号） -->
          <div class="grid gap-1.5">
            <Label for="account" class="text-xs">{{ t("public.auth.accountLabel") }}</Label>
            <Input
              id="account"
              v-model="account"
              type="text"
              required
              autocomplete="username"
              :placeholder="t('public.auth.accountPlaceholder')"
              class="h-10 rounded-lg border-neutral-200 focus-visible:border-[#0F4C3A] focus-visible:ring-1 focus-visible:ring-[#0F4C3A]/20 focus-visible:outline-none dark:border-input dark:focus-visible:border-ring dark:focus-visible:ring-ring/20"
            />
          </div>

          <div class="grid gap-1.5">
            <Label for="password" class="text-xs">{{ t("public.auth.passwordLabel") }}</Label>
            <div class="relative">
              <Input
                id="password"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                required
                :placeholder="t('public.auth.passwordPlaceholder')"
                autocomplete="current-password"
                class="h-10 rounded-lg border-neutral-200 pr-10 focus-visible:border-[#0F4C3A] focus-visible:ring-1 focus-visible:ring-[#0F4C3A]/20 focus-visible:outline-none dark:border-input dark:focus-visible:border-ring dark:focus-visible:ring-ring/20"
              />
              <button
                type="button"
                data-test="password-visibility-toggle"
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

          <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />

          <Button
            type="submit"
            :disabled="loading"
            class="h-10 w-full rounded-lg bg-[#0F4C3A] text-white hover:bg-[#135D47] dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
          >
            <Loader2 v-if="loading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <span>{{ loading ? t("public.auth.signingIn") : t("public.auth.signIn") }}</span>
            <ArrowRight v-if="!loading" :size="14" aria-hidden="true" />
          </Button>

          <div class="flex items-center justify-between text-xs">
            <button
              type="button"
              data-test="back-to-otp"
              class="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              @click="switchStep('email')"
            >
              <ArrowLeft :size="12" aria-hidden="true" />
              {{ t("public.auth.useOtpTab") }}
            </button>
            <RouterLink
              :to="resolvePath('/password-reset')"
              data-test="forgot-password"
              class="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              {{ t("public.auth.forgotPassword") }}
            </RouterLink>
          </div>
        </form>

        <!-- 底部密码登录切换与安全声明 -->
        <div class="mt-6 border-t border-border pt-4 text-center">
          <RouterLink
            v-if="isRegisterRoute && step !== 'password'"
            :to="resolvePath('/login')"
            data-test="auth-switch-login-footer"
            class="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft :size="12" aria-hidden="true" />
            {{ t("public.auth.backToLogin") }}
          </RouterLink>
          <button
            v-else-if="step !== 'password'"
            type="button"
            data-test="toggle-password-login"
            class="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
            @click="switchStep('password')"
          >
            <KeyRound :size="12" aria-hidden="true" />
            {{ t("public.auth.usePasswordTab") }}
          </button>
          <p class="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
            <LockKeyhole :size="12" aria-hidden="true" />
            {{ t("public.auth.privacyNote") }}
          </p>
          <p class="mt-2 flex items-center justify-center gap-3 text-[11px] text-muted-foreground">
            <RouterLink
              :to="resolvePath('/privacy')"
              data-test="login-privacy-link"
              class="underline-offset-4 hover:text-foreground hover:underline"
            >
              {{ t("public.landing.footer.privacy") }}
            </RouterLink>
            <span aria-hidden="true">·</span>
            <RouterLink
              :to="resolvePath('/terms')"
              data-test="login-terms-link"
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
