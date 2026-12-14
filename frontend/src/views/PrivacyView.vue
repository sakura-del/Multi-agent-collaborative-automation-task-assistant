<script setup lang="ts">
import { LockKeyhole } from "lucide-vue-next";

import PublicLegalShell, { type LegalHighlight } from "@/components/legal/PublicLegalShell.vue";
import { GITHUB_ISSUES_URL, SUPPORT_EMAIL, SUPPORT_EMAIL_HREF } from "@/config/site";

const PRIVACY_HIGHLIGHTS: LegalHighlight[] = [
  {
    title: "绝不用于模型训练",
    description: "您上传的文献 PDF、题录与综述草稿绝不会用于训练任何公共或私有大模型。",
    tone: "verified",
    icon: "shield",
  },
  {
    title: "私有隔离存储",
    description: "数据存储在受控云服务器与专属 PostgreSQL 库，按账号/工作空间严格隔离。",
    tone: "validated",
    icon: "database",
  },
  {
    title: "BYOK 密钥加密",
    description: "自带 API Key 在服务端对称加密存储，明文仅进不出，仅在您本人任务时调用。",
    tone: "audited",
    icon: "key",
  },
];
</script>

<template>
  <PublicLegalShell
    active-page="privacy"
    eyebrow="PRIVACY POLICY · 数据安全与隐私承诺"
    eyebrow-tone="verified"
    title="VeriPaper 隐私政策"
    meta="更新日期：2026 年 12 月 11 日 · 生效版本：v1.1"
    :highlights="PRIVACY_HIGHLIGHTS"
  >
    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">1. 我们收集哪些信息</h2>
      <ul class="mt-2 list-disc space-y-1.5 pl-5">
        <li>
          <strong>账号信息</strong>：您用于登录/注册的电子邮箱地址、用户名及第三方 OAuth（Google/GitHub）授权的唯一标识。
        </li>
        <li>
          <strong>研究内容与上传文件</strong>：您主动上传至知识库的文献（PDF/Markdown/文本）、导入的参考文献题录（BibTeX/RIS）、创建的综述课题、筛选决策及导出产物。
        </li>
        <li>
          <strong>模型凭据（可选）</strong>：若您选择自带模型（BYOK），我们会保存加密后的 API Key、接口 Base URL 与模型名称。
        </li>
        <li>
          <strong>基础运行日志与匿名漏斗计数</strong>：用于保障服务稳定性、限流防刷与改进产品体验的匿名页面访问与任务状态汇总计数。
        </li>
      </ul>
    </section>

    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">
        2. 上传文献的存储位置与模型训练承诺
      </h2>
      <ul class="mt-2 list-disc space-y-1.5 pl-5">
        <li>
          <strong>存储位置</strong>：您上传的所有文献原始文件、向量分块索引及结构化数据均存储于 VeriPaper 受控云服务器（独立 Docker 数据卷与 PostgreSQL 数据库），全链路采用 HTTPS/TLS 加密传输，且仅在您本人（或您显式邀请的团队工作区成员）权限范围内可读。
        </li>
        <li>
          <strong>模型训练声明</strong>：我们<strong>绝不会</strong>将您上传的文献原文、未发表手稿或研究提问用于微调或训练任何大语言模型。执行综述任务时，系统仅按需把当前任务所需的检索片段发送至您选择的推理模型接口以完成文本综合与核验。
        </li>
      </ul>
    </section>

    <section>
      <h2 class="text-base font-bold text-slate-900 dark:text-slate-50">
        3. 数据保留、删除与您的权利
      </h2>
      <p class="mt-2">
        您可以随时在工作台内删除已上传的知识库文档、引用库条目、Word 模板与自带 API Key 凭据；删除后对应分块与索引记录将同步清理。若需要彻底注销账号并清除全部历史数据，可前往
        <RouterLink
          to="/settings/account"
          class="font-medium text-sky-700 underline underline-offset-2 hover:text-sky-900 dark:text-sky-300 dark:hover:text-sky-200"
        >设置 → 账号设置</RouterLink>
        使用「永久注销账号」自助完成（需用户名二次确认；设置过密码的账号还需复核密码），也可通过
        <a
          :href="SUPPORT_EMAIL_HREF"
          class="font-medium text-sky-700 underline underline-offset-2 hover:text-sky-900 dark:text-sky-300 dark:hover:text-sky-200"
        >{{ SUPPORT_EMAIL }}</a>
        联系我们协助处理。注销后账号及全部业务数据不可恢复，且原登录凭据立即失效。
      </p>
    </section>

    <template #contact>
      <p class="flex items-center gap-1.5 font-bold">
        <LockKeyhole :size="13" aria-hidden="true" />
        <span>联系方式</span>
      </p>
      <p class="mt-1">
        如对本隐私政策或个人信息处理有任何疑问，可发邮件至
        <a
          :href="SUPPORT_EMAIL_HREF"
          class="font-semibold text-sky-800 underline underline-offset-2 hover:text-sky-950 dark:text-sky-200 dark:hover:text-white"
        >{{ SUPPORT_EMAIL }}</a>
        ，或在工作台左下角「意见反馈」提交，也可前往
        <a
          :href="GITHUB_ISSUES_URL"
          target="_blank"
          rel="noopener noreferrer"
          class="font-semibold text-sky-800 underline underline-offset-2 hover:text-sky-950 dark:text-sky-200 dark:hover:text-white"
        >GitHub Issues</a>
        与项目维护者联系。
      </p>
    </template>
  </PublicLegalShell>
</template>
