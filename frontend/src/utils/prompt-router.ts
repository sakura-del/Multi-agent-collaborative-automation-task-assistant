/** 全局 AI 入口跨页预填导入页的临时 sessionStorage 键 */
export const REFERENCE_IMPORT_PREFILL_KEY = "vp:reference-import:prefill";

/** 综述结果页一键送审时暂存正文与标题的 sessionStorage 键（#148 #4） */
export const MANUSCRIPT_REVIEW_PREFILL_KEY = "vp:manuscript-review:prefill";

export interface ManuscriptReviewPrefillPayload {
  taskId: string;
  title: string;
  markdown: string;
}

export type DirectRouteIntent =
  | { kind: "import_references"; content: string }
  | { kind: "manuscript_review" };

const BIBTEX_RE = /@[a-zA-Z]+\s*\{/;
const RIS_RE = /(?:^|\n)TY\s{1,2}-\s/;
const NOTEEXPRESS_RE = /\{Reference Type\}\s*:/i;
const DOI_RE = /\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+\b/;
/* i18n-ignore-start */
const SNOWBALL_HINT_RE = /滚雪球|引文追踪|snowball/i;
const IMPORT_HINT_RE = /导入|解析|入库|bib|ris|import|parse/i;
const REVIEW_HINT_RE =
  /(?:草稿预审|审稿|预审(?:我的)?(?:草稿|论文|稿件)|评审(?:我的)?(?:草稿|论文|稿件)|manuscript\s+review|(?:review|audit|check)\s+(?:my\s+)?(?:draft|manuscript|paper))/i;
/* i18n-ignore-end */

/**
 * 识别无需走综述任务创建的直达高意图（题录/DOI 导入、草稿预审）。
 * 返回 null 表示交由后续后端意图分类决定是发起研究任务还是进入 AI 对话。
 */
export function detectDirectRouteIntent(raw: string): DirectRouteIntent | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (
    BIBTEX_RE.test(trimmed) ||
    RIS_RE.test(trimmed) ||
    NOTEEXPRESS_RE.test(trimmed) ||
    (DOI_RE.test(trimmed) &&
      !SNOWBALL_HINT_RE.test(trimmed) &&
      (trimmed.length <= 120 || IMPORT_HINT_RE.test(trimmed)))
  ) {
    return { kind: "import_references", content: trimmed };
  }

  if (REVIEW_HINT_RE.test(trimmed)) {
    return { kind: "manuscript_review" };
  }

  return null;
}
