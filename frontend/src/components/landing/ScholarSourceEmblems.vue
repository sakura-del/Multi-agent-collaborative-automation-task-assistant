<script setup lang="ts">
defineProps<{
  source: string;
}>();
</script>

<template>
  <!-- 五大学术源与标准彩色微标（arXiv / PubMed / OpenAlex / Semantic Scholar / Vault 等） -->
  <svg
    v-if="source === 'arXiv'"
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <path d="M3.5 3.5L14.5 14.5" stroke="#B91C1C" stroke-width="2.3" stroke-linecap="round" />
    <path d="M14.5 3.5L3.5 14.5" stroke="#64748B" stroke-width="2.1" stroke-linecap="round" />
    <circle cx="9" cy="9" r="1.5" fill="#EF4444" />
  </svg>

  <svg
    v-else-if="source === 'PubMed'"
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <rect x="2.2" y="2.8" width="13.6" height="12.4" rx="2.4" fill="#1E3A8A" />
    <path d="M5.2 12.2V6L9 9.7L12.8 6V12.2" stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M2.2 12.8H15.8" stroke="#60A5FA" stroke-width="1" stroke-opacity="0.65" />
  </svg>

  <svg
    v-else-if="source === 'OpenAlex'"
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <circle cx="9" cy="9" r="6.2" stroke="#0284C7" stroke-width="1.4" fill="#E0F2FE" fill-opacity="0.55" />
    <ellipse cx="9" cy="9" rx="2.8" ry="6.2" stroke="#0EA5E9" stroke-width="1.2" />
    <path d="M3 9H15" stroke="#0284C7" stroke-width="1.2" />
    <circle cx="9" cy="9" r="1.4" fill="#0369A1" />
  </svg>

  <svg
    v-else-if="source === 'Semantic Scholar'"
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <polygon points="9,2.2 15.6,9 9,15.8 2.4,9" fill="#2563EB" />
    <polygon points="9,2.2 15.6,9 9,9" fill="#F59E0B" />
    <polygon points="9,9 15.6,9 9,15.8" fill="#38BDF8" />
    <circle cx="9" cy="9" r="1.5" fill="#FFFFFF" />
  </svg>

  <svg
    v-else-if="source === 'Crossref'"
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <polygon points="3,5 10.5,2.5 10.5,7.5 3,10" fill="#10B981" />
    <polygon points="15,8 7.5,10.5 7.5,15.5 15,13" fill="#3B82F6" />
  </svg>

  <svg
    v-else-if="source === 'PRISMA 2020'"
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <path d="M3 4H15L10.6 9.5V14.2L7.4 13V9.5L3 4Z" fill="#2DD4BF" fill-opacity="0.28" stroke="#0D9488" stroke-width="1.4" stroke-linejoin="round" />
  </svg>

  <svg
    v-else-if="source === 'CSL 1.0'"
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <rect x="3.5" y="2.5" width="11" height="13" rx="2" fill="#EEF2FF" stroke="#6366F1" stroke-width="1.4" />
    <path d="M6.2 6.5H11.8M6.2 9.2H11.8M6.2 11.9H9.5" stroke="#4F46E5" stroke-width="1.3" stroke-linecap="round" />
  </svg>

  <svg
    v-else
    class="size-3.5 shrink-0"
    viewBox="0 0 18 18"
    fill="none"
    aria-hidden="true"
  >
    <!-- 双层档案夹微标（BibTeX / RIS / PDF Vault） -->
    <path d="M2.5 5.2C2.5 4.2 3.3 3.4 4.3 3.4H7.4L8.8 4.9H13.7C14.7 4.9 15.5 5.7 15.5 6.7V13C15.5 14 14.7 14.8 13.7 14.8H4.3C3.3 14.8 2.5 14 2.5 13V5.2Z" fill="#64748B" fill-opacity="0.25" stroke="#475569" stroke-width="1.3" />
    <path d="M3.5 7.5H14.5" stroke="#475569" stroke-width="1.2" />
  </svg>
</template>
