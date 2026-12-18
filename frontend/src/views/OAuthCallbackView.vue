<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { Loader2 } from "lucide-vue-next";

import ErrorBanner from "@/components/common/ErrorBanner.vue";
import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import ThemeModeMenu from "@/components/common/ThemeModeMenu.vue";
import { trackEvent } from "@/api/growth";
import { resolvePublicLocalePath, type AppLocale } from "@/i18n";
import { useAuthStore } from "@/stores/auth";

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const loginPath = computed(() => resolvePublicLocalePath("/login", locale.value as AppLocale) ?? "/login");
const errorMessage = ref("");

onMounted(async () => {
  const code = typeof route.query.code === "string" ? route.query.code.trim() : "";
  if (!code) {
    errorMessage.value = t("public.auth.oauthMissingCode");
    return;
  }
  try {
    await auth.loginWithOAuthCode(code);
    trackEvent("auth_success", { method: "oauth", is_new_user: auth.justRegistered });
    await router.replace({ name: "tasks" });
  } catch (error) {
    errorMessage.value = (error as Error).message || t("public.auth.oauthError");
  }
});
</script>

<template>
  <div class="relative flex min-h-dvh items-center justify-center bg-background px-4 pt-16 pb-10 sm:pt-10">
    <div class="absolute top-4 right-4 z-20 flex items-center gap-2 sm:top-6 sm:right-8">
      <LocaleSwitcher variant="pill" placement="bottom-end" test-prefix="auth-locale" />
      <ThemeModeMenu test-prefix="auth-theme-mode" />
    </div>
    <div class="w-full max-w-md rounded-lg border border-border bg-card p-6 text-center">
      <template v-if="!errorMessage">
        <Loader2 class="mx-auto size-6 animate-spin text-[#0F4C3A] dark:text-primary motion-reduce:animate-none" aria-hidden="true" />
        <p class="mt-3 text-sm font-medium text-foreground">{{ t("public.auth.oauthTitle") }}</p>
        <p class="mt-1 text-xs text-muted-foreground">{{ t("public.auth.oauthEntering") }}</p>
      </template>
      <template v-else>
        <div class="text-balance">
          <ErrorBanner :message="errorMessage" @dismiss="errorMessage = ''" />
        </div>
        <RouterLink
          :to="loginPath"
          class="mt-3 inline-block rounded text-xs font-medium text-[#0F4C3A] underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-primary"
        >
          {{ t("public.auth.backToLoginPage") }}
        </RouterLink>
      </template>
    </div>
  </div>
</template>
