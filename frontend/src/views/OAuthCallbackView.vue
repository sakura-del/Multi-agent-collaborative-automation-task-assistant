<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { Loader2 } from "lucide-vue-next";

import PublicAuthShell from "@/components/auth/PublicAuthShell.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import VeriPaperPrismLogo from "@/components/common/VeriPaperPrismLogo.vue";
import { trackEvent } from "@/api/growth";
import { useAuthStore } from "@/stores/auth";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const errorMessage = ref("");

onMounted(async () => {
  const code = typeof route.query.code === "string" ? route.query.code.trim() : "";
  if (!code) {
    errorMessage.value = "缺少第三方授权交换码，请返回登录页重试";
    return;
  }
  try {
    await auth.loginWithOAuthCode(code);
    trackEvent("auth_success", { method: "oauth", is_new_user: auth.justRegistered });
    await router.replace({ name: "tasks" });
  } catch (error) {
    errorMessage.value = (error as Error).message || "第三方登录失败，请重试";
  }
});
</script>

<template>
  <PublicAuthShell variant="compact">
    <div class="py-2 text-center">
      <VeriPaperPrismLogo :size="38" class="mx-auto" />

      <template v-if="!errorMessage">
        <Loader2
          class="mx-auto mt-4 size-6 animate-spin text-sky-600 motion-reduce:animate-none dark:text-emerald-400"
          aria-hidden="true"
        />
        <p class="mt-3 text-sm font-bold text-slate-900 dark:text-slate-50">
          正在完成第三方登录…
        </p>
        <p class="mt-1 text-xs text-slate-600 dark:text-slate-300">
          即将进入 VeriPaper 工作台
        </p>
      </template>

      <template v-else>
        <div class="mt-4 text-left text-balance">
          <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />
        </div>
        <RouterLink
          to="/login"
          data-test="oauth-back-login"
          class="mt-4 inline-flex items-center rounded-lg px-2 py-1 text-xs font-semibold text-sky-700 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:outline-none dark:text-sky-300"
        >
          返回登录页
        </RouterLink>
      </template>
    </div>
  </PublicAuthShell>
</template>
