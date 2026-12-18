import { getActivePinia } from "pinia";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { authApi } from "@/api/auth";
import { useAuthStore } from "@/stores/auth";
import { resolvePublicLocalePath, setLocale, type AppLocale } from "./index";

/**
 * 统一语言切换 Composable：
 * - 切换 Vue I18n 全局 locale + 持久化 localStorage + `<html lang>`；
 * - 若当前处于支持 `/en` 前缀的公开页（如 `/`、`login`、`privacy`），自动镜像跳转到对应语言 URL；
 * - 若用户已登录且非测试场景，静默将偏好同步至后端 `PATCH /auth/me/preferences`。
 */
export function useLocale() {
  const { locale, t } = useI18n();
  const route = useRoute();
  const router = useRouter();
  const activePinia = getActivePinia();
  const auth = activePinia ? useAuthStore(activePinia) : null;

  const currentLocale = computed<AppLocale>(() =>
    locale.value === "en" ? "en" : "zh-CN",
  );
  const isEn = computed(() => currentLocale.value === "en");

  async function switchLocale(next: AppLocale): Promise<void> {
    if (
      currentLocale.value === next &&
      route.path === (resolvePublicLocalePath(route.path, next) ?? route.path)
    ) {
      return;
    }

    setLocale(next, { persist: true });

    const targetPublicPath = resolvePublicLocalePath(route.path, next);
    if (targetPublicPath && targetPublicPath !== route.path) {
      const nextQuery = { ...route.query };
      delete nextQuery.lang;
      await router.replace({
        path: targetPublicPath,
        query: nextQuery,
        hash: route.hash,
      });
    }

    if (auth?.authenticated && import.meta.env.MODE !== "test") {
      void authApi
        .updatePreferences({ preferred_locale: next })
        .then((updated) => {
          if (auth.user) {
            auth.user = { ...auth.user, preferred_locale: updated.preferred_locale };
          }
        })
        .catch(() => undefined);
    }
  }

  return {
    locale: currentLocale,
    isEn,
    t,
    switchLocale,
  };
}
