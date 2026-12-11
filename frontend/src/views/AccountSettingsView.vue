<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { AlertTriangle, Loader2, ShieldAlert, Trash2, UserRound } from "lucide-vue-next";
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
import { useAuthStore } from "@/stores/auth";
import { toastSuccess } from "@/lib/toast";

// 账号设置（Issue #170）：账号信息展示 + 自助注销。
// 注销为不可恢复操作：用户名二次确认 → ConfirmBar 二次确认 → DELETE /account。
const router = useRouter();
const auth = useAuthStore();

const username = computed(() => auth.user?.username ?? "—");
const email = computed(() => auth.user?.email ?? "—");
const emailVerified = computed(() => Boolean(auth.user?.email_verified_at));
const roleLabel = computed(() => (auth.user?.role === "admin" ? "管理员" : "普通用户"));
const registeredAt = computed(() => {
  const raw = auth.user?.created_at;
  if (!raw) return "—";
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("zh-CN");
});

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
    error.value = `请输入当前用户名「${username.value}」以继续。`;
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
      `账号已注销，已清理 ${result.deleted_documents} 篇文档、${result.deleted_files} 个文件。`,
    );
    await router.replace({ name: "landing" });
  } catch (err) {
    error.value = (err as ApiError)?.message || "注销失败，请稍后重试。";
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="mx-auto max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
    <PageHeader title="账号设置" description="查看账号信息，或永久注销账号与全部数据。" />

    <div class="mt-6 space-y-6">
      <Card data-test="account-profile-card">
        <CardHeader>
          <CardTitle class="flex items-center gap-2 text-base">
            <UserRound class="h-4 w-4 text-muted-foreground" />
            账号信息
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl class="grid gap-x-8 gap-y-4 sm:grid-cols-2">
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">用户名</dt>
              <dd class="text-sm font-medium" data-test="account-username">{{ username }}</dd>
            </div>
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">邮箱</dt>
              <dd class="flex items-center gap-2 text-sm font-medium">
                <span data-test="account-email">{{ email }}</span>
                <Badge v-if="emailVerified" variant="secondary" class="text-[11px]">已验证</Badge>
                <Badge v-else variant="outline" class="text-[11px]">未验证</Badge>
              </dd>
            </div>
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">账号角色</dt>
              <dd class="text-sm font-medium" data-test="account-role">{{ roleLabel }}</dd>
            </div>
            <div class="space-y-1">
              <dt class="text-xs text-muted-foreground">注册时间</dt>
              <dd class="text-sm font-medium">{{ registeredAt }}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card class="border-destructive/40" data-test="account-danger-zone">
        <CardHeader>
          <CardTitle class="flex items-center gap-2 text-base text-destructive">
            <ShieldAlert class="h-4 w-4" />
            危险操作：永久注销账号
          </CardTitle>
        </CardHeader>
        <CardContent class="space-y-4">
          <div class="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-muted-foreground">
            <p class="flex items-start gap-2">
              <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <span>
                注销后<b class="text-destructive">不可恢复</b>：你的任务与生成结果、知识库文档及向量索引、
                引用库、工作区、API Key 与全部上传/产物文件都会被永久删除，账号也无法再次登录。
                已发布的公开页面（如隐私政策、服务条款）不受影响。
              </span>
            </p>
          </div>

          <ErrorBanner v-if="error" :message="error" data-test="account-delete-error" />

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-2">
              <Label for="account-confirm-username">输入用户名以确认</Label>
              <Input
                id="account-confirm-username"
                v-model="confirmUsername"
                data-test="account-confirm-username"
                :placeholder="`请输入：${username}`"
                autocomplete="off"
              />
            </div>
            <div class="space-y-2">
              <Label for="account-confirm-password">当前密码（如使用邮箱验证码登录可留空）</Label>
              <Input
                id="account-confirm-password"
                v-model="password"
                data-test="account-confirm-password"
                type="password"
                autocomplete="current-password"
                placeholder="设置过密码的账号需填写"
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
              永久注销账号
            </Button>
            <span class="text-xs text-muted-foreground">
              若需要帮助，可联系
              <a class="underline underline-offset-2" :href="`mailto:support@veripaper.me`">
                support@veripaper.me
              </a>
              。
            </span>
          </div>

          <ConfirmBar
            :open="confirmOpen"
            title="确认永久注销账号？"
            consequence="此操作会立即删除账号与全部业务数据，且无法撤销。"
            confirm-label="确认注销"
            cancel-label="我再想想"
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
