<script setup lang="ts">
import PublicLegalShell, { type LegalHighlight } from "@/components/legal/PublicLegalShell.vue";
import { SUPPORT_EMAIL, SUPPORT_EMAIL_HREF } from "@/config/site";

const TERMS_HIGHLIGHTS: LegalHighlight[] = [
  {
    title: "学术伦理与人工终审",
    description: "综述正文与核验结论供科研辅助参考，最终发表文本与学术伦理责任由研究者本人把关。",
    tone: "validated",
    icon: "scale",
  },
  {
    title: "每月 3 篇免费额度",
    description: "新邮箱验证自动建号享每月 3 篇综述额度；使用自带模型（BYOK）不消耗平台篇数。",
    tone: "verified",
    icon: "sparkles",
  },
  {
    title: "知识产权与自助注销",
    description: "上传文献与辅助产出归您或原版权方所有，支持随时在账号设置中永久注销清理。",
    tone: "audited",
    icon: "lock",
  },
];
</script>

<template>
  <PublicLegalShell
    active-page="terms"
    eyebrow="TERMS OF SERVICE · 学术合规与服务条款"
    eyebrow-tone="validated"
    title="VeriPaper 用户协议"
    meta="更新日期：2026 年 12 月 11 日 · 生效版本：v1.1"
    :highlights="TERMS_HIGHLIGHTS"
  >
    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">
        1. 服务说明与学术合规责任
      </h2>
      <p class="mt-2">
        VeriPaper 是面向学术研究者的文献综述辅助工作台，提供多库检索、PRISMA 筛选、结构化证据提取与引文核验功能。系统输出的综述正文、核验结论与参考文献格式仅供科研辅助参考，<strong>最终公开发表或提交的学术文本、引用准确性与学术伦理责任由使用者本人审核并承担</strong>。
      </p>
    </section>

    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">2. 账号与额度规则</h2>
      <ul class="mt-2 list-disc space-y-1.5 pl-5">
        <li>
          新邮箱通过验证码或一键登录链接验证后即自动创建账号，可享受免费版每月 3 篇平台综述体验额度（单次任务文献数上限 15 篇）；使用自带模型（BYOK）默认不消耗平台篇数额度。
        </li>
        <li>
          请妥善保管您的登录凭据与开放 API Key，不得利用自动化脚本恶意刷取平台免费算力或绕过限流保护；如发现批量滥用行为，平台有权限制或暂停相关账号。
        </li>
      </ul>
    </section>

    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">3. 内容归属与知识产权</h2>
      <p class="mt-2">
        您上传的文献、个人笔记以及通过 VeriPaper 辅助生成的综述内容，其知识产权归您（或原文献版权方）所有；您应确保上传至知识库的文献具有合法的个人学习研究使用权，不得利用本服务传播侵权或违法内容。
      </p>
    </section>

    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">4. 服务可用性与条款更新</h2>
      <p class="mt-2">
        第三方学术检索接口（如 arXiv、PubMed、OpenAlex、Semantic Scholar、Crossref）及外部大模型 API 可能受上游限流或网络波动影响，我们将尽力提供降级与重试保护，但不对第三方服务的连续可用性作绝对担保。协议如有重大更新，将在页面公布更新日期。
      </p>
    </section>

    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">5. 账号注销</h2>
      <p class="mt-2">
        您可以随时前往
        <RouterLink
          to="/settings/account"
          class="font-medium text-sky-700 underline underline-offset-2 hover:text-sky-900 dark:text-sky-300 dark:hover:text-sky-200"
        >设置 → 账号设置</RouterLink>
        自助永久注销账号。注销将立即删除账号、任务与生成结果、知识库文档及向量索引、引用库、工作区、API Key 与全部上传/产物文件，操作不可恢复；已依法留存或对外公开的页面内容不受影响。
      </p>
    </section>

    <template #contact>
      <p>
        如对本协议或账号注销有任何疑问，可发邮件至
        <a
          :href="SUPPORT_EMAIL_HREF"
          class="font-semibold text-sky-800 underline underline-offset-2 hover:text-sky-950 dark:text-sky-200 dark:hover:text-white"
        >{{ SUPPORT_EMAIL }}</a>
        。协议如有重大变更，将在本页更新日期与版本号。
      </p>
    </template>
  </PublicLegalShell>
</template>
