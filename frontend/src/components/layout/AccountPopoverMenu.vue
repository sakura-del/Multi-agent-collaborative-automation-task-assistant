<script setup lang="ts">
/**
 * 共享账户气泡菜单：供左轨底部「账号」与顶栏右上双环冰晶头像共同复用，
 * 集中承载「我的套餐 / API Key / 账号设置 / 管理员看板 / 意见反馈 / 退出登录」。
 */
import { computed } from "vue";
import {
  CreditCard,
  Gauge,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MessageSquarePlus,
  UserRound,
} from "lucide-vue-next";

const props = withDefaults(
  defineProps<{
    username: string;
    email: string;
    isAdmin?: boolean;
    testPrefix?: string;
  }>(),
  {
    isAdmin: false,
    testPrefix: "nav",
  },
);

const emit = defineEmits<{
  (event: "close"): void;
  (event: "openFeedback"): void;
  (event: "logout"): void;
}>();

const prefix = computed(() => props.testPrefix || "nav");
</script>

<template>
  <div class="space-y-2 overflow-hidden rounded-[inherit]">
    <div class="border-b border-black/8 px-2 pb-2 dark:border-white/10">
      <p class="truncate text-xs font-semibold text-foreground">{{ props.username }}</p>
      <p v-if="props.email" class="truncate text-[11px] text-muted-foreground">{{ props.email }}</p>
    </div>

    <div class="flex flex-col gap-0.5">
      <RouterLink
        :to="{ name: 'plan' }"
        :data-test="`${prefix}-plan`"
        role="menuitem"
        class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
        @click="emit('close')"
      >
        <CreditCard :size="13" aria-hidden="true" />
        <span>我的套餐</span>
      </RouterLink>

      <RouterLink
        :to="{ name: 'api-keys' }"
        :data-test="`${prefix}-api-keys`"
        role="menuitem"
        class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
        @click="emit('close')"
      >
        <KeyRound :size="13" aria-hidden="true" />
        <span>API Key</span>
      </RouterLink>

      <RouterLink
        :to="{ name: 'account-settings' }"
        :data-test="`${prefix}-account-settings`"
        role="menuitem"
        class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
        @click="emit('close')"
      >
        <UserRound :size="13" aria-hidden="true" />
        <span>账号设置</span>
      </RouterLink>

      <template v-if="props.isAdmin">
        <div class="my-0.5 border-t border-black/8 dark:border-white/10" aria-hidden="true" />
        <RouterLink
          :to="{ name: 'admin-console' }"
          :data-test="`${prefix}-admin-console`"
          role="menuitem"
          class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
          @click="emit('close')"
        >
          <LayoutDashboard :size="13" aria-hidden="true" />
          <span>后台管理</span>
        </RouterLink>
        <RouterLink
          :to="{ name: 'admin-byok' }"
          :data-test="`${prefix}-admin-byok`"
          role="menuitem"
          class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
          @click="emit('close')"
        >
          <Gauge :size="13" aria-hidden="true" />
          <span>BYOK 看板</span>
        </RouterLink>
      </template>

      <div class="my-0.5 border-t border-black/8 dark:border-white/10" aria-hidden="true" />

      <button
        type="button"
        :data-test="`${prefix}-feedback`"
        role="menuitem"
        class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-foreground/90 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.07]"
        @click="
          emit('close');
          emit('openFeedback');
        "
      >
        <MessageSquarePlus :size="13" aria-hidden="true" />
        <span>意见反馈</span>
      </button>

      <button
        type="button"
        :data-test="`${prefix}-logout`"
        aria-label="退出登录"
        role="menuitem"
        class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
        @click="
          emit('close');
          emit('logout');
        "
      >
        <LogOut :size="13" aria-hidden="true" />
        <span>退出登录</span>
      </button>
    </div>
  </div>
</template>
