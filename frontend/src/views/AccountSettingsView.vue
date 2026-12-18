<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { AlertTriangle, Check, Globe, Loader2, ShieldAlert, Trash2, UserRound } from "lucide-vue-next";
import PageHeader from "@/components/common/PageHeader.vue";
import ConfirmBar from "@/components/common/ConfirmBar.vue";
import ErrorBanner from "@/components/common/ErrorBanner.vue";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { deleteCurrentAccount } from "@/api/account";
import type { ApiError } from "@/api/client";
import { getCurrentLocale, type AppLocale } from "@/i18n";
import { useLocale } from "@/i18n/useLocale";
import { useAuthStore } from "@/stores/auth";
import { toastSuccess } from "@/lib/toast";

// 账号设置（Issue #170 + i18n 偏好设置）：账号信息展示 + 界面语言偏好 + 自助注销。
// 注销为不可恢复操作：用户名二次确认 → ConfirmBar 二次确认 → DELETE /account。
const router = useRouter();
const auth = useAuthStore();
const { locale, t, switchLocale } = useLocale();

const username = computed(() => auth.user?.username ?? "—");
const email = computed(() => auth.user?.email ?? "—");
const emailVerified = computed(() => Boolean(auth.user?.email_verified_at));
const roleLabel = computed(() =>
  auth.user?.role === "admin"
    ? t("settings.account.roleAdmin")
    : t("settings.account.roleUser"),
);
const registeredAt = computed(() => {
  // 显式读取 locale.value，保证切换界面语言时注册时间格式化同步刷新
  const current = locale.value;
  const raw = auth.user?.created_at;
  if (!raw) return "—";
  const date = new Date(raw);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString(
        (current || getCurrentLocale()) === "en" ? "en-US" : "zh-CN",
      );
});

const LOCALE_OPTIONS: readonly { value: AppLocale; labelKey: string; badge: string }[] = [
  { value: "zh-CN", labelKey: "settings.account.languageZhCN", badge: "中" }, // i18n-ignore
  { value: "en", labelKey: "settings.account.languageEn", badge: "EN" },
];

const switchingLocale = ref(false);

async function handleSelectLocale(next: AppLocale): Promise<void> {
  if (switchingLocale.value) return;
  switchingLocale.value = true;
  try {
    await switchLocale(next);
  } finally {
    switchingLocale.value = false;
  }
}

const confirmUsername = ref("");
const password = ref("");
const confirmOpen = ref(false);
const submitting = ref(false);
const error = ref<string | null>(null);

const canRequest = computed(
  () => confirmUsername.value.trim().length > 0 && confirmUsername.value.trim() === username.value,
);

function requestDelete(): void {
  error.value = null;
  if (!canRequest.value) {
    error.value = t("settings.account.errUsernameMismatch", { username: username.value });
    return;
  }
  confirmOpen.value = true;
}

function cancelDelete(): void {
  confirmOpen.value = false;
}

async function confirmDelete(): Promise<void> {
  if (submitting.value) return;
  submitting.value = true;
  error.value = null;
  try {
    const result = await deleteCurrentAccount({
      confirm_username: confirmUsername.value.trim(),
      ...(password.value ? { password: password.value } : {}),
    });
    // 先清空本地登录态再跳转，避免路由守卫拿旧缓存回跳工作台
    auth.logout();
    confirmOpen.value = false;
    toastSuccess(
      t("settings.account.toastDeleted", {
        docs: result.deleted_documents,
        files: result.deleted_files,
      }),
    );
    await router.replace({ name: "landing" });
  } catch (err) {
    error.value = (err as ApiError)?.message || t("settings.account.errDeleteFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
    <PageHeader :title="t('settings.account.title')" :description="t('settings.account.subtitle')" />

    <div class="mt-6 space-y-6">
      <Card data-test="account-profile-card">
        <CardHeader>
          <CardTitle class="flex items-center gap-2 text-base">
            <UserRound class="h-4 w-4 text-muted-foreground" />
            {{ t("settings.account.profileCardTitle") }}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl class="grid gap-x-8 gap-y-4 sm:grid-cols-2">
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">{{ t("settings.account.username") }}</dt>
              <dd class="text-sm font-medium" data-test="account-username">{{ username }}</dd>
            </div>
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">{{ t("settings.account.email") }}</dt>
              <dd class="flex items-center gap-2 text-sm font-medium">
                <span data-test="account-email">{{ email }}</span>
                <Badge v-if="emailVerified" variant="secondary" class="text-[11px]">
                  {{ t("settings.account.verified") }}
                </Badge>
                <Badge v-else variant="outline" class="text-[11px]">
                  {{ t("settings.account.unverified") }}
                </Badge>
              </dd>
            </div>
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">{{ t("settings.account.role") }}</dt>
              <dd class="text-sm font-medium" data-test="account-role">{{ roleLabel }}</dd>
            </div>
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">{{ t("settings.account.registeredAt") }}</dt>
              <dd class="text-sm font-medium tabular-nums">{{ registeredAt }}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <!-- 界面语言设置卡片（决策 3.A：支持即时热切换并在后台同步 preferred_locale） -->
      <Card data-test="account-locale-section">
        <CardHeader>
          <CardTitle class="flex items-center gap-2 text-base">
            <Globe class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            {{ t("settings.account.languageTitle") }}
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-3">
          <p class="text-sm text-muted-foreground">
            {{ t("settings.account.languageDesc") }}
          </p>
          <div
            class="grid gap-2.5 sm:grid-cols-2"
            role="radiogroup"
            :aria-label="t('settings.account.languageTitle')"
          >
            <button
              v-for="option in LOCALE_OPTIONS"
              :key="option.value"
              type="button"
              role="radio"
              :aria-checked="locale === option.value"
              :data-test="`account-locale-${option.value}`"
              :disabled="switchingLocale"
              :class="[
                'flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
                locale === option.value
                  ? 'border-primary/60 bg-primary/[0.06] font-medium text-foreground ring-1 ring-primary/20'
                  : 'border-border bg-background text-foreground hover:border-border-strong hover:bg-muted/40',
              ]"
              @click="handleSelectLocale(option.value)"
            >
              <span class="flex items-center gap-2.5">
                <span class="inline-flex min-w-6 items-center justify-center rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                  {{ option.badge }}
                </span>
                <span>{{ t(option.labelKey) }}</span>
              </span>
              <Check
                v-if="locale === option.value"
                class="h-4 w-4 shrink-0 text-primary"
                aria-hidden="true"
              />
            </button>
          </div>
        </CardContent>
      </Card>

      <Card class="border-destructive/40" data-test="account-danger-zone">
        <CardHeader>
          <CardTitle class="flex items-center gap-2 text-base text-destructive">
            <ShieldAlert class="h-4 w-4" />
            {{ t("settings.account.dangerTitle") }}
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-4">
          <div class="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-muted-foreground">
            <p class="flex items-start gap-2">
              <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <span>
                {{ t("settings.account.dangerWarningPrefix") }}<b class="text-destructive">{{ t("settings.account.dangerWarningBold") }}</b>{{ t("settings.account.dangerWarningSuffix") }}
              </span>
            </p>
          </div>

          <ErrorBanner v-if="error" :message="error" data-test="account-delete-error" />

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-2">
              <Label for="account-confirm-username">{{ t("settings.account.confirmUsernameLabel") }}</Label>
              <Input
                id="account-confirm-username"
                v-model="confirmUsername"
                data-test="account-confirm-username"
                :placeholder="t('settings.account.confirmUsernamePlaceholder', { username })"
                autocomplete="off"
              />
            </div>
            <div class="space-y-2">
              <Label for="account-confirm-password">{{ t("settings.account.confirmPasswordLabel") }}</Label>
              <Input
                id="account-confirm-password"
                v-model="password"
                data-test="account-confirm-password"
                type="password"
                autocomplete="current-password"
                :placeholder="t('settings.account.confirmPasswordPlaceholder')"
              />
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-3">
            <Button
              variant="destructive"
              data-test="account-delete-btn"
              :disabled="submitting || !canRequest"
              @click="requestDelete"
            >
              <Loader2 v-if="submitting" class="mr-2 h-4 w-4 animate-spin" />
              <Trash2 v-else class="mr-2 h-4 w-4" />
              {{ t("settings.account.deleteBtn") }}
            </Button>
            <span class="text-xs text-muted-foreground">
              {{ t("settings.account.supportPrefix") }}
              <a class="underline underline-offset-2" :href="`mailto:support@veripaper.me`">
                {{ t("settings.account.supportEmail") }}
              </a>{{ t("settings.account.supportSuffix") }}
            </span>
          </div>

          <ConfirmBar
            :open="confirmOpen"
            :title="t('settings.account.confirmBarTitle')"
            :consequence="t('settings.account.confirmBarConsequence')"
            :confirm-label="t('settings.account.confirmBarConfirm')"
            :cancel-label="t('settings.account.confirmBarCancel')"
            confirm-testid="account-delete-confirm"
            cancel-testid="account-delete-cancel"
            :loading="submitting"
            @confirm="confirmDelete"
            @cancel="cancelDelete"
          />
        </CardContent>
      </Card>
    </div>
  </div>
</template>
