/**
 * 论断核验（Issue #31 Phase 2）的展示映射与载荷解析。
 *
 * `review_report.claim_checks` 是 JSON 透传字段：旧任务没有、坏的条目可能缺键，
 * 所以渲染前必须逐条校验。判定值来自后端 Literal，未知值一律丢弃——
 * 不把「看不懂的判定」伪装成 supported。
 */
import type { ClaimCheckResult, ClaimVerdict, EvidenceLocator } from "@/api/types";
import { isEnglishLocale } from "@/i18n";

/* i18n-ignore-start */
const CLAIM_VERDICT_LABELS_ZH: Record<ClaimVerdict, string> = {
  supported: "支持",
  weakly_supported: "弱支持",
  overstated: "夸大",
  misrepresented: "曲解",
  contradicted: "矛盾",
  unverifiable: "无法核验",
};
/* i18n-ignore-end */

const CLAIM_VERDICT_LABELS_EN: Record<ClaimVerdict, string> = {
  supported: "Supported",
  weakly_supported: "Weak Support",
  overstated: "Overstated",
  misrepresented: "Misrepresented",
  contradicted: "Contradicted",
  unverifiable: "Unverifiable",
};

export const CLAIM_VERDICT_LABELS: Record<ClaimVerdict, string> = new Proxy(
  CLAIM_VERDICT_LABELS_ZH,
  {
    get(_, prop: ClaimVerdict) {
      return (isEnglishLocale() ? CLAIM_VERDICT_LABELS_EN : CLAIM_VERDICT_LABELS_ZH)[prop];
    },
  },
);

/** 徽章配色：只有 contradicted 用强警示，其余按严重度递减 */
export const CLAIM_VERDICT_TONES: Record<ClaimVerdict, string> = {
  supported: "border-success/30 bg-success/10 text-success",
  weakly_supported: "border-warning/30 bg-warning/10 text-warning",
  overstated: "border-warning/30 bg-warning/10 text-warning",
  misrepresented: "border-destructive/30 bg-destructive/10 text-destructive",
  contradicted: "border-destructive/40 bg-destructive/15 text-destructive",
  unverifiable: "border-border bg-muted text-muted-foreground",
};

const CLAIM_VERDICTS = Object.keys(CLAIM_VERDICT_LABELS) as ClaimVerdict[];

function isVerdict(value: unknown): value is ClaimVerdict {
  return typeof value === "string" && (CLAIM_VERDICTS as readonly string[]).includes(value);
}

function parseLocator(value: unknown): EvidenceLocator | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const pageStart =
    typeof raw.page_start === "number" && Number.isInteger(raw.page_start) && raw.page_start >= 1
      ? raw.page_start
      : null;
  const pageEnd =
    typeof raw.page_end === "number" && Number.isInteger(raw.page_end) && raw.page_end >= 1
      ? raw.page_end
      : pageStart;
  const sectionTitle =
    typeof raw.section_title === "string" && raw.section_title.trim()
      ? raw.section_title.trim()
      : null;
  const tableRef =
    typeof raw.table_ref === "string" && raw.table_ref.trim() ? raw.table_ref.trim() : null;
  if (pageStart === null && sectionTitle === null && tableRef === null) {
    return null;
  }
  return {
    page_start: pageStart,
    page_end: pageEnd,
    section_title: sectionTitle,
    table_ref: tableRef,
  };
}

/** 格式化定位标签：PDF 第 5 页 · 3.2 实验设置 · Table 2 */
export function formatEvidenceLocator(locator?: EvidenceLocator | null): string | null {
  if (!locator) return null;
  const parts: string[] = [];
  if (locator.page_start) {
    const end =
      locator.page_end && locator.page_end > locator.page_start ? `–${locator.page_end}` : "";
    parts.push(
      isEnglishLocale()
        ? `PDF p. ${locator.page_start}${end}`
        : `PDF 第 ${locator.page_start}${end} 页`, // i18n-ignore
    );
  }
  if (locator.section_title) parts.push(locator.section_title);
  if (locator.table_ref) parts.push(locator.table_ref);
  return parts.length ? parts.join(" · ") : null;
}

/** 解析 `review_report.claim_checks`：非法条目逐条丢弃，不猜测、不伪造。 */
export function parseClaimChecks(value: unknown): ClaimCheckResult[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const checks: ClaimCheckResult[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const claimId = record.claim_id;
    const sentence = record.sentence_text;
    if (typeof claimId !== "string" || !claimId || typeof sentence !== "string" || !sentence) {
      continue;
    }
    if (!isVerdict(record.verdict)) {
      continue;
    }
    const refs = Array.isArray(record.cited_ref_ids)
      ? record.cited_ref_ids.filter((ref): ref is string => typeof ref === "string")
      : [];
    const confidence =
      typeof record.confidence === "number" && Number.isFinite(record.confidence)
        ? Math.min(1, Math.max(0, record.confidence))
        : 0;
    checks.push({
      claim_id: claimId,
      sentence_text: sentence,
      cited_ref_ids: refs,
      verdict: record.verdict,
      confidence,
      rationale: typeof record.rationale === "string" ? record.rationale : "",
      evidence_quote: typeof record.evidence_quote === "string" ? record.evidence_quote : null,
      suggested_fix: typeof record.suggested_fix === "string" ? record.suggested_fix : null,
      evidence_scope:
        record.evidence_scope === "full_text" || record.evidence_scope === "abstract_only"
          ? record.evidence_scope
          : null,
      evidence_passage:
        typeof record.evidence_passage === "string" ? record.evidence_passage : null,
      locator: parseLocator(record.locator),
    });
  }
  return checks;
}

/** 判定严重度排序：抽屉里先展示最需要用户处理的论断。 */
export function claimSeverity(verdict: ClaimVerdict): number {
  return {
    contradicted: 0,
    misrepresented: 1,
    overstated: 2,
    weakly_supported: 3,
    unverifiable: 4,
    supported: 5,
  }[verdict];
}
