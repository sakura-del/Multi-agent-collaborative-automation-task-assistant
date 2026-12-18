<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { getActivePinia } from "pinia";
import { ArrowLeft } from "lucide-vue-next";

import LocaleSwitcher from "@/components/common/LocaleSwitcher.vue";
import { SUPPORT_EMAIL, SUPPORT_EMAIL_HREF } from "@/config/site";
import { resolvePublicLocalePath, type AppLocale } from "@/i18n";

const { t, locale } = useI18n();
const isEn = computed(() => locale.value === "en");
const hasActivePinia = Boolean(getActivePinia());

function resolvePath(path: string): string {
  return resolvePublicLocalePath(path, locale.value as AppLocale) ?? path;
}
</script>

<template>
  <div class="min-h-dvh bg-[#FAF9F6] text-[#111827] dark:bg-background dark:text-foreground">
    <header class="border-b border-[#E5E7EB] bg-white/90 dark:border-border dark:bg-card/80">
      <div class="mx-auto flex h-14 max-w-4xl items-center justify-between gap-3 px-4 sm:px-6">
        <RouterLink
          :to="resolvePath('/')"
          data-test="terms-back-home"
          class="inline-flex items-center gap-1.5 text-xs font-medium text-[#4B5563] hover:text-[#111827] dark:text-muted-foreground dark:hover:text-foreground"
        >
          <ArrowLeft :size="14" aria-hidden="true" />
          {{ t("public.legal.backHome") }}
        </RouterLink>
        <div class="flex items-center gap-3">
          <RouterLink
            :to="resolvePath('/privacy')"
            class="text-xs font-medium text-[#0F4C3A] hover:underline dark:text-primary"
          >
            {{ t("public.legal.viewPrivacy") }}
          </RouterLink>
          <LocaleSwitcher
            v-if="hasActivePinia"
            variant="pill"
            placement="bottom-end"
            test-prefix="terms-locale"
          />
        </div>
      </div>
    </header>

    <main class="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12">
      <article class="rounded-xl border border-[#E5E7EB] bg-white p-6 sm:p-10 dark:border-border dark:bg-card">
        <p class="text-xs font-semibold tracking-wider text-[#0F4C3A] uppercase dark:text-primary">
          {{ t("public.legal.termsEyebrow") }}
        </p>
        <h1 data-test="terms-title" class="mt-2 font-display text-2xl font-semibold sm:text-3xl">
          {{ t("public.legal.termsTitle") }}
        </h1>
        <p class="mt-2 text-xs text-[#6B7280] dark:text-muted-foreground">
          {{ t("public.legal.lastUpdated") }}
        </p>

        <template v-if="isEn">
          <div class="mt-8 space-y-6 text-sm leading-7 text-[#374151] dark:text-foreground/90">
            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                1. Service Scope &amp; Academic Responsibility
              </h2>
              <p class="mt-2">
                VeriPaper is an evidence-driven literature synthesis workspace offering multi-database search, PRISMA screening, structured extraction, and citation verification. Generated synthesis drafts, verification verdicts, and formatted bibliographies are intended as research assistance; <strong>you remain solely responsible for verifying accuracy, citations, and academic integrity in any published or submitted work</strong>.
              </p>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                2. Accounts &amp; Usage Quotas
              </h2>
              <ul class="mt-2 list-disc space-y-1.5 pl-5">
                <li>Signing in with a new email via verification code or magic link automatically creates an account with a free allowance of 3 platform reviews per month (up to 15 papers per task). Tasks running with your own API key (BYOK) do not consume platform review quota.</li>
                <li>Keep your login credentials and API keys secure. Automated abuse, scraping, or bypassing rate limits is prohibited and may result in account suspension.</li>
              </ul>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                3. Ownership &amp; Intellectual Property
              </h2>
              <p class="mt-2">
                You (or the respective rights holders) retain full intellectual property rights over your uploaded papers, notes, and reviews generated with VeriPaper. You warrant that you hold lawful rights for personal research use over any files uploaded to your Knowledge Base.
              </p>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                4. Service Availability &amp; Updates
              </h2>
              <p class="mt-2">
                Third-party academic APIs (arXiv, PubMed, OpenAlex, Semantic Scholar, Crossref) and external LLM providers may experience upstream rate limits or outages. We implement fallback and retry safeguards, but do not warrant uninterrupted third-party availability. Material updates to these terms will be posted with an updated effective date.
              </p>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                5. Account Deletion
              </h2>
              <p class="mt-2">
                You may permanently delete your account anytime at
                <RouterLink
                  :to="{ name: 'account-settings' }"
                  class="text-[#0F4C3A] underline underline-offset-2 dark:text-primary"
                >Settings → Account Settings</RouterLink>. Account deletion immediately and irreversibly erases your account, review tasks, Knowledge Base files and vector indexes, Reference Library, workspaces, API keys, and exported artifacts.
              </p>
            </section>

            <section class="rounded-lg border border-[#E5E7EB] bg-[#FAF9F6] p-4 text-xs text-[#4B5563] dark:border-border dark:bg-muted/30 dark:text-muted-foreground">
              <p class="mt-1">
                Questions regarding these Terms or account deletion? Contact us at
                <a
                  :href="SUPPORT_EMAIL_HREF"
                  class="text-[#0F4C3A] underline underline-offset-2 dark:text-primary"
                >{{ SUPPORT_EMAIL }}</a>.
              </p>
            </section>
          </div>
        </template>

        <!-- i18n-ignore-start -->
        <template v-else>
          <div class="mt-8 space-y-6 text-sm leading-7 text-[#374151] dark:text-foreground/90">
            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                1. 服务说明与学术合规责任
              </h2>
              <p class="mt-2">
                VeriPaper 是面向学术研究者的文献综述辅助工作台，提供多库检索、PRISMA 筛选、结构化证据提取与引文核验功能。系统输出的综述正文、核验结论与参考文献格式仅供科研辅助参考，<strong>最终公开发表或提交的学术文本、引用准确性与学术伦理责任由使用者本人审核并承担</strong>。
              </p>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                2. 账号与额度规则
              </h2>
              <ul class="mt-2 list-disc space-y-1.5 pl-5">
                <li>新邮箱通过验证码或一键登录链接验证后即自动创建账号，可享受免费版每月 3 篇平台综述体验额度（单次任务文献数上限 15 篇）；使用自带模型（BYOK）默认不消耗平台篇数额度。</li>
                <li>请妥善保管您的登录凭据与开放 API Key，不得利用自动化脚本恶意刷取平台免费算力或绕过限流保护；如发现批量滥用行为，平台有权限制或暂停相关账号。</li>
              </ul>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                3. 内容归属与知识产权
              </h2>
              <p class="mt-2">
                您上传的文献、个人笔记以及通过 VeriPaper 辅助生成的综述内容，其知识产权归您（或原文献版权方）所有；您应确保上传至知识库的文献具有合法的个人学习研究使用权，不得利用本服务传播侵权或违法内容。
              </p>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                4. 服务可用性与条款更新
              </h2>
              <p class="mt-2">
                第三方学术检索接口（如 arXiv、PubMed、OpenAlex、Semantic Scholar、Crossref）及外部大模型 API 可能受上游限流或网络波动影响，我们将尽力提供降级与重试保护，但不对第三方服务的连续可用性作绝对担保。协议如有重大更新，将在页面公布更新日期。
              </p>
            </section>

            <section>
              <h2 class="text-base font-semibold text-[#111827] dark:text-foreground">
                5. 账号注销
              </h2>
              <p class="mt-2">
                您可以随时前往
                <RouterLink
                  :to="{ name: 'account-settings' }"
                  class="text-[#0F4C3A] underline underline-offset-2 dark:text-primary"
                >设置 → 账号设置</RouterLink>
                自助永久注销账号。注销将立即删除账号、任务与生成结果、知识库文档及向量索引、引用库、工作区、API Key 与全部上传/产物文件，操作不可恢复；已依法留存或对外公开的页面内容不受影响。
              </p>
            </section>

            <section class="rounded-lg border border-[#E5E7EB] bg-[#FAF9F6] p-4 text-xs text-[#4B5563] dark:border-border dark:bg-muted/30 dark:text-muted-foreground">
              <p class="mt-1">
                如对本协议或账号注销有任何疑问，可发邮件至
                <a
                  :href="SUPPORT_EMAIL_HREF"
                  class="text-[#0F4C3A] underline underline-offset-2 dark:text-primary"
                >{{ SUPPORT_EMAIL }}</a>
                。协议如有重大变更，将在本页更新日期与版本号。
              </p>
            </section>
          </div>
        </template>
        <!-- i18n-ignore-end -->
      </article>
    </main>
  </div>
</template>
