<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  LockKeyhole,
  Mail,
  Sparkles,
} from "lucide-vue-next";

import OtpSixBoxInput from "@/components/auth/OtpSixBoxInput.vue";
import PublicAuthShell from "@/components/auth/PublicAuthShell.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authApi } from "@/api/auth";
import { trackEvent } from "@/api/growth";
import { useAuthStore } from "@/stores/auth";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

type AuthStep = "email" | "code" | "password";

const step = ref<AuthStep>(route.query.mode === "password" ? "password" : "email");
const otpEmail = ref("");
const otpCode = ref("");
const cooldown = ref(0);
let cooldownTimer: ReturnType<typeof setInterval> | null = null;

// 密码兜底登录（保留给管理员或老账号）
const account = ref("");
const password = ref("");

const loading = ref(false);
const magicChecking = ref(false);
const errorMessage = ref("");
const statusMessage = ref("");

const isRegisterRoute = computed(() => route.name === "register");

const heading = computed(() => {
  if (step.value === "code") {
    return {
      title: "输入邮箱验证码",
      hint: "输入发送至您学术邮箱的 6 位确认码以进入工作台",
    };
  }
  if (step.value === "password") {
    return {
      title: "账号密码登录",
      hint: "使用已有用户名/邮箱与密码访问工作台",
    };
  }
  if (isRegisterRoute.value) {
    return {
      title: "创建 VeriPaper 账号",
      hint: "输入学术或个人邮箱，即刻获取验证码或一键登录链接",
    };
  }
  return {
    title: "登录或创建账号",
    hint: "输入学术或个人邮箱，即刻获取验证码或一键登录链接",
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
  if (typeof redirect === "string" && redirect.startsWith("/")) {
    await router.push(redirect);
    return;
  }
  const topic = typeof route.query.topic === "string" ? route.query.topic.trim() : "";
  await router.push(topic ? { name: "tasks", query: { topic } } : { name: "tasks" });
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
    errorMessage.value = (error as Error).message || "验证码发送失败";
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
    errorMessage.value = (error as Error).message || "验证码无效或已过期";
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
    // Issue #168 渠道漏斗：账号密码是主要登录路径，必须上报 auth_success
    trackEvent("auth_success", { method: "password", is_new_user: auth.justRegistered });
    await redirectAfterAuth();
  } catch (error) {
    errorMessage.value = (error as Error).message || "账号或密码错误";
  } finally {
    loading.value = false;
  }
}

function switchStep(next: AuthStep) {
  errorMessage.value = "";
  statusMessage.value = "";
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
    errorMessage.value = (error as Error).message || "一键登录链接无效或已过期，请重新获取验证码";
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
  <PublicAuthShell variant="split">
    <div class="w-full">
      <header class="text-center">
        <p
          v-if="step === 'code'"
          class="text-[11px] font-bold tracking-widest text-cyan-700 uppercase dark:text-cyan-300"
        >
          STEP 2 OF 2 · 验证码核验
        </p>

        <h1
          data-test="auth-title"
          class="text-[26px] leading-tight font-extrabold tracking-tight text-slate-900 dark:text-slate-50"
          :class="{ 'mt-1.5': step === 'code' }"
        >
          {{ heading.title }}
        </h1>
        <p
          data-test="auth-hint"
          class="mt-2 text-[13px] leading-5 text-slate-600 dark:text-slate-300"
        >
          {{ heading.hint }}
        </p>

        <div
          v-if="step === 'email'"
          data-test="auth-unified-callout"
          class="mt-5 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 rounded-[10px] border border-sky-200/80 bg-gradient-to-r from-sky-50/90 via-cyan-50/85 to-emerald-50/85 px-3.5 py-2 text-[11.5px] font-medium text-slate-700 dark:border-cyan-400/30 dark:from-sky-500/12 dark:via-cyan-500/12 dark:to-emerald-500/12 dark:text-cyan-100"
        >
          <Sparkles :size="12" class="shrink-0 text-sky-600 dark:text-cyan-300" aria-hidden="true" />
          <span>新邮箱验证后自动建号，每月免费获得 3 篇额度</span>
          <span aria-hidden="true">·</span>
          <RouterLink
            v-if="isRegisterRoute"
            to="/login"
            data-test="auth-switch-login"
            class="shrink-0 font-bold text-slate-900 underline-offset-4 hover:underline dark:text-white"
          >
            已有账号登录
          </RouterLink>
          <RouterLink
            v-else
            to="/demo"
            data-test="auth-try-demo"
            class="shrink-0 font-bold text-slate-900 underline-offset-4 hover:underline dark:text-white"
          >
            体验示例 →
          </RouterLink>
        </div>
      </header>

      <div
        v-if="magicChecking"
        key="step-magic"
        data-test="magic-checking"
        class="vp-glass-card mt-6 flex items-center justify-center gap-2.5 rounded-[10px] px-4 py-5 text-sm text-slate-700 dark:text-slate-200"
      >
        <Loader2
          class="size-4 animate-spin text-sky-600 motion-reduce:animate-none dark:text-emerald-400"
          aria-hidden="true"
        />
        <span>正在验证一键登录链接…</span>
      </div>

      <div v-else-if="step === 'email'" key="step-email" class="mt-5 space-y-4">
        <!-- Step 1：Google / GitHub + 邮箱一键登录注册一体流 -->
        <div class="space-y-2.5">
          <a
            :href="googleAuthUrl"
            data-test="oauth-google-btn"
            class="vp-glass-card flex h-11 w-full items-center justify-center gap-2.5 rounded-[10px] px-4 text-xs font-semibold text-slate-800 transition-colors hover:bg-white focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none dark:text-slate-100 dark:hover:bg-slate-800/95"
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
            <span>使用 Google 账号继续</span>
          </a>

          <a
            :href="githubAuthUrl"
            data-test="oauth-github-btn"
            class="vp-glass-card flex h-11 w-full items-center justify-center gap-2.5 rounded-[10px] px-4 text-xs font-semibold text-slate-800 transition-colors hover:bg-white focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none dark:text-slate-100 dark:hover:bg-slate-800/95"
          >
            <svg
              class="size-4 shrink-0 text-slate-900 dark:text-white"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.69-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11.02 11.02 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.07.78 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"
              />
            </svg>
            <span>使用 GitHub 账号继续</span>
          </a>
        </div>

        <div class="relative flex items-center py-0.5">
          <div class="h-px flex-1 bg-slate-200/80 dark:bg-white/12" />
          <span class="px-3 text-[11px] font-medium text-slate-600 dark:text-slate-300">或</span>
          <div class="h-px flex-1 bg-slate-200/80 dark:bg-white/12" />
        </div>

        <form class="space-y-3.5" @submit.prevent="handleSendOtp">
          <div class="space-y-1.5">
            <Label for="otp-email" class="text-xs font-semibold text-slate-700 dark:text-slate-200">
              邮箱地址
            </Label>
            <div class="relative">
              <Mail
                :size="15"
                class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-500 dark:text-slate-400"
                aria-hidden="true"
              />
              <Input
                id="otp-email"
                v-model="otpEmail"
                data-test="otp-email-input"
                type="email"
                required
                autocomplete="email"
                placeholder="researcher@university.edu"
                class="h-11 rounded-[10px] border-slate-200/90 bg-white/95 pl-10 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:ring-2 focus-visible:ring-sky-400/25 focus-visible:outline-none dark:border-white/12 dark:bg-slate-900/70 dark:text-slate-50 dark:placeholder:text-slate-400"
              />
            </div>
          </div>

          <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />

          <button
            type="submit"
            data-test="otp-send-btn"
            :disabled="loading"
            class="vp-cta-btn inline-flex h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] text-xs font-bold disabled:opacity-60 sm:text-sm"
          >
            <Loader2
              v-if="loading"
              :size="15"
              class="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span>{{ loading ? "发送中…" : "使用邮箱继续" }}</span>
            <ArrowRight v-if="!loading" :size="15" aria-hidden="true" />
          </button>
        </form>
      </div>

      <form
        v-else-if="step === 'code'"
        key="step-code"
        class="mt-5"
        @submit.prevent="handleVerifyOtp"
      >
        <!-- Step 2：6 格毛玻璃验证码核验流（1:1 对齐原定稿图 2） -->
        <div
          v-if="statusMessage"
          data-test="otp-sent-notice"
          class="vp-state-verified flex items-center justify-center gap-2 rounded-[10px] px-3.5 py-2.5 text-xs"
        >
          <CheckCircle2 :size="15" class="shrink-0" aria-hidden="true" />
          <p class="min-w-0 truncate">
            验证码已发送至 <strong class="font-bold">{{ otpEmail }}</strong>
          </p>
        </div>

        <div class="my-5">
          <OtpSixBoxInput v-model="otpCode" :disabled="loading" />
        </div>

        <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />

        <button
          type="submit"
          data-test="otp-verify-btn"
          :disabled="loading"
          class="vp-cta-btn inline-flex h-12 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] text-xs font-bold disabled:opacity-60 sm:text-sm dark:shadow-[0_12px_28px_-4px_rgba(56,189,248,0.45),0_4px_16px_-2px_rgba(52,211,153,0.35)]"
        >
          <Loader2
            v-if="loading"
            :size="15"
            class="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span>{{ loading ? "验证中…" : "验证并进入工作台" }}</span>
          <ArrowRight v-if="!loading" :size="15" aria-hidden="true" />
        </button>

        <div class="mt-3.5 flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            data-test="otp-change-email"
            class="inline-flex cursor-pointer items-center gap-1 font-medium text-slate-600 transition-colors hover:text-slate-950 dark:text-slate-300 dark:hover:text-white"
            @click="switchStep('email')"
          >
            <ArrowLeft :size="13" aria-hidden="true" />
            <span>更换邮箱</span>
          </button>

          <button
            type="button"
            data-test="otp-resend-btn"
            :disabled="cooldown > 0 || loading"
            class="inline-flex min-w-[6.5rem] cursor-pointer items-center justify-end gap-1 text-right font-medium text-slate-600 tabular-nums transition-colors hover:text-slate-950 disabled:cursor-default disabled:opacity-60 dark:text-slate-300 dark:hover:text-white"
            @click="handleResendOtp"
          >
            <Clock :size="12" aria-hidden="true" />
            <span>{{ cooldown > 0 ? `${cooldown}s 后可重发` : "重新发送验证码" }}</span>
          </button>
        </div>
      </form>

      <form
        v-else
        key="step-password"
        class="mt-5 space-y-3.5"
        @submit.prevent="handlePasswordLogin"
      >
        <!-- Step 3：账号密码兜底态（默认不挂载 #account，兼容 e2e/support/auth.ts） -->
        <div class="space-y-1.5">
          <Label for="account" class="text-xs font-semibold text-slate-700 dark:text-slate-200">
            用户名 / 邮箱
          </Label>
          <Input
            id="account"
            v-model="account"
            type="text"
            required
            autocomplete="username"
            placeholder="请输入用户名或邮箱"
            class="h-11 rounded-[10px] border-slate-200/90 bg-white/95 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:ring-2 focus-visible:ring-sky-400/25 focus-visible:outline-none dark:border-white/12 dark:bg-slate-900/70 dark:text-slate-50 dark:placeholder:text-slate-400"
          />
        </div>

        <div class="space-y-1.5">
          <Label for="password" class="text-xs font-semibold text-slate-700 dark:text-slate-200">
            密码
          </Label>
          <Input
            id="password"
            v-model="password"
            type="password"
            required
            placeholder="请输入密码"
            autocomplete="current-password"
            class="h-11 rounded-[10px] border-slate-200/90 bg-white/95 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:border-sky-500 focus-visible:ring-2 focus-visible:ring-sky-400/25 focus-visible:outline-none dark:border-white/12 dark:bg-slate-900/70 dark:text-slate-50 dark:placeholder:text-slate-400"
          />
        </div>

        <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />

        <button
          type="submit"
          :disabled="loading"
          class="vp-cta-btn inline-flex h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] text-xs font-bold disabled:opacity-60 sm:text-sm"
        >
          <Loader2
            v-if="loading"
            :size="15"
            class="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span>{{ loading ? "登录中…" : "登录" }}</span>
          <ArrowRight v-if="!loading" :size="15" aria-hidden="true" />
        </button>

        <div class="flex items-center justify-between gap-2 pt-1 text-xs">
          <button
            type="button"
            data-test="back-to-otp"
            class="inline-flex cursor-pointer items-center gap-1 font-medium text-slate-600 transition-colors hover:text-slate-950 dark:text-slate-300 dark:hover:text-white"
            @click="switchStep('email')"
          >
            <ArrowLeft :size="13" aria-hidden="true" />
            <span>返回邮箱验证码登录</span>
          </button>

          <RouterLink
            to="/password-reset"
            data-test="forgot-password"
            class="font-medium text-sky-700 underline-offset-4 hover:underline dark:text-sky-300"
          >
            忘记密码？
          </RouterLink>
        </div>
      </form>

      <!-- 卡片底部极简双端栏 / Step 2 垃圾箱与 OAuth 兜底条 -->
      <div v-if="step === 'code'" key="footer-code" class="mt-6 pt-2">
        <p
          data-test="otp-spam-hint"
          class="text-center text-[11px] leading-relaxed text-slate-600 dark:text-slate-300"
        >
          <span>邮件延迟？请检查「垃圾邮件」文件夹，或改用</span>
          <svg
            class="mx-1 inline-block size-3.5 align-[-2px]"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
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
          <span>Google / GitHub 一键登录</span>
        </p>

        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <RouterLink
            v-if="isRegisterRoute"
            to="/login"
            data-test="auth-switch-login-footer"
            class="font-medium text-sky-700 hover:underline dark:text-sky-300"
          >
            已有账号？去登录
          </RouterLink>
          <button
            v-else
            type="button"
            data-test="toggle-password-login"
            class="cursor-pointer font-medium text-sky-700 hover:underline dark:text-sky-300"
            @click="switchStep('password')"
          >
            使用账号密码登录
          </button>

          <p class="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <RouterLink
              to="/terms"
              data-test="login-terms-link"
              class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
            >
              用户协议
            </RouterLink>
            <span aria-hidden="true">·</span>
            <RouterLink
              to="/privacy"
              data-test="login-privacy-link"
              class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
            >
              隐私政策
            </RouterLink>
          </p>
        </div>
      </div>

      <div v-else-if="step === 'email'" key="footer-email" class="mt-7">
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <RouterLink
            v-if="isRegisterRoute"
            to="/login"
            data-test="auth-switch-login-footer"
            class="font-medium text-sky-700 hover:underline dark:text-sky-300"
          >
            已有账号？去登录
          </RouterLink>
          <button
            v-else
            type="button"
            data-test="toggle-password-login"
            class="cursor-pointer font-medium text-sky-700 hover:underline dark:text-sky-300"
            @click="switchStep('password')"
          >
            使用账号密码登录
          </button>

          <p class="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <RouterLink
              to="/terms"
              data-test="login-terms-link"
              class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
            >
              用户协议
            </RouterLink>
            <span aria-hidden="true">·</span>
            <RouterLink
              to="/privacy"
              data-test="login-privacy-link"
              class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
            >
              隐私政策
            </RouterLink>
          </p>
        </div>
      </div>

      <div
        v-else
        key="footer-password"
        class="mt-6 border-t border-slate-200/75 pt-4 dark:border-white/10"
      >
        <p class="flex items-center justify-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
          <LockKeyhole :size="12" aria-hidden="true" />
          <span>你的研究数据仅对当前工作空间可见，绝不用于训练模型</span>
        </p>
        <p class="mt-2 flex items-center justify-center gap-3 text-[11px] text-slate-600 dark:text-slate-300">
          <RouterLink
            to="/terms"
            data-test="login-terms-link"
            class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
          >
            用户协议
          </RouterLink>
          <span aria-hidden="true">·</span>
          <RouterLink
            to="/privacy"
            data-test="login-privacy-link"
            class="underline-offset-4 hover:text-slate-950 hover:underline dark:hover:text-white"
          >
            隐私政策
          </RouterLink>
        </p>
      </div>
    </div>
  </PublicAuthShell>
</template>
