<template>
  <div class="relative flex h-16 w-11 shrink-0 items-center justify-center select-none" aria-hidden="true">
    <svg class="h-16 w-11 overflow-visible" viewBox="0 0 44 64" fill="none">
      <!-- 微缩立体学术文档纸页 -->
      <rect
        x="8"
        y="10"
        width="28"
        height="40"
        rx="4"
        class="fill-white/95 stroke-slate-300/90 dark:fill-slate-800/90 dark:stroke-slate-600/80"
        stroke-width="1"
      />
      <path d="M28 10v8h8" class="stroke-slate-300/80 dark:stroke-slate-600" stroke-width="1" fill="none" />
      <line
        x1="13"
        y1="23"
        x2="31"
        y2="23"
        class="stroke-slate-200 dark:stroke-slate-700"
        stroke-width="1.5"
        stroke-linecap="round"
      />
      <line
        x1="13"
        y1="28"
        x2="29"
        y2="28"
        class="stroke-slate-200 dark:stroke-slate-700"
        stroke-width="1.5"
        stroke-linecap="round"
      />
      <line
        x1="13"
        y1="33"
        x2="31"
        y2="33"
        class="stroke-slate-200 dark:stroke-slate-700"
        stroke-width="1.5"
        stroke-linecap="round"
      />
      <line
        x1="13"
        y1="38"
        x2="25"
        y2="38"
        class="stroke-slate-200 dark:stroke-slate-700"
        stroke-width="1.5"
        stroke-linecap="round"
      />
      <!-- 交叉穿过的双色发光光纤流线 -->
      <path d="M-2 22 C 14 22, 28 42, 46 42" stroke="url(#fiberMint)" stroke-width="2.2" stroke-linecap="round" />
      <path d="M-2 42 C 14 42, 28 22, 46 22" stroke="url(#fiberBlue)" stroke-width="2.2" stroke-linecap="round" />
      <defs>
        <linearGradient id="fiberMint" x1="0" y1="0" x2="44" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.75" />
          <stop offset="100%" stop-color="#34D399" stop-opacity="0.95" />
        </linearGradient>
        <linearGradient id="fiberBlue" x1="0" y1="0" x2="44" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#818CF8" stop-opacity="0.85" />
          <stop offset="100%" stop-color="#38BDF8" stop-opacity="0.95" />
        </linearGradient>
      </defs>
    </svg>
  </div>
</template>
