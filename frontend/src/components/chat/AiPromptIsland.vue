<script setup lang="ts">
/**
 * 方案 A：底部居中 38px 袖珍微型 AI 灵动胶囊（Teleport 到 body）。
 * 收起态体积轻量零遮挡，兼容既有 [data-test="chat-fab"] / z-30 契约；
 * 点击或按 Cmd/Ctrl+J 原位展开 ChatShell 液态水晶对话舱。
 */
import { Command, Send } from "lucide-vue-next";

import { useChatStore } from "@/stores/chat";
import { formatShortcut } from "@/utils/platform";

const chat = useChatStore();
</script>

<template>
  <Teleport to="body">
    <button
      type="button"
      data-test="chat-fab"
      data-vp-interactive
      aria-label="打开会话"
      :title="`打开 AI 助手与论断核验 (${formatShortcut('J')})`"
      class="vp-glass-navbar fixed bottom-[calc(0.8rem+env(safe-area-inset-bottom))] left-1/2 z-30 inline-flex h-[38px] -translate-x-1/2 cursor-pointer items-center gap-2.5 rounded-full pl-3.5 pr-1.5 text-xs shadow-lg transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none motion-reduce:hover:translate-y-0 md:left-[calc(50%+48px)]"
      @click="chat.openShell()"
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        class="size-3.5 shrink-0 text-sky-500 dark:text-cyan-400"
        aria-hidden="true"
      >
        <path
          d="M6.8 1.8L8.1 5.4L11.7 6.7L8.1 8L6.8 11.6L5.5 8L1.9 6.7L5.5 5.4L6.8 1.8Z"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linejoin="round"
        />
        <path
          d="M12.4 9.6L13 11.3L14.7 11.9L13 12.5L12.4 14.2L11.8 12.5L10.1 11.9L11.8 11.3L12.4 9.6Z"
          fill="currentColor"
        />
      </svg>
      <span class="font-semibold tracking-tight whitespace-nowrap text-foreground">问 VeriPaper</span>
      <span class="text-muted-foreground" aria-hidden="true">·</span>
      <span class="whitespace-nowrap text-muted-foreground">核验论断</span>
      <kbd
        title="快捷键 Ctrl+J / ⌘J"
        class="ml-0.5 hidden items-center gap-0.5 rounded-[7px] border border-slate-300/60 bg-white/55 px-1.5 py-0.5 font-sans text-[10.5px] font-semibold text-slate-600 sm:inline-flex dark:border-white/15 dark:bg-white/[0.08] dark:text-slate-300"
      >
        <Command class="size-2.5 stroke-[2]" aria-hidden="true" />
        <span>J</span>
      </kbd>
      <span
        class="ml-0.5 inline-flex size-[26px] shrink-0 items-center justify-center rounded-full bg-gradient-to-tr from-[#3B82F6] to-[#6366F1] shadow-[0_0_12px_rgba(59,130,246,0.45)]"
        :class="
          chat.sending || chat.streamingMessageId
            ? 'ring-2 ring-sky-300/65 animate-pulse motion-reduce:animate-none'
            : ''
        "
        aria-hidden="true"
      >
        <Send class="size-3 -translate-x-[0.5px] translate-y-[0.5px] text-white" :stroke-width="2" />
      </span>
    </button>
  </Teleport>
</template>
