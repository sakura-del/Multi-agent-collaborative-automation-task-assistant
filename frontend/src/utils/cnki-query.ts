/**
 * 知网检索式构造（2026-11-30 真实知网逐条实测后确定）。
 *
 * 规则（知网高级检索/一框式检索语法）：
 * - 同一检索项内可用 `*`（与）、`+`（或）、`-`（非）、`()`，运算符前后留空格；
 * - 检索词含空格或 `* + - ( ) / % =` 等特殊符号时，必须用半角单引号或双引号包裹；
 * - 检索框单次输入上限 120 字符，超限按整词截断（不切半个词）；
 * - `korder` 参数：`TKA` = 篇关摘、`SU` = 主题；`crossids` 限定学术期刊/学位/会议。
 *
 * 实测结论（任务「基于STM32的运动手环设计」关键词组）：
 * - 篇关摘 + 技术锚点组合 `STM32 * (运动手环设计 + 智能穿戴设备)` → 43 条，首条即目标文献；
 * - 关键词字段（KY）全 AND → 0 条；主题字段同式 → 17 条；
 * - 无锚点时主题字段或运算召回最稳（数百条），全 AND 会因长关键词不匹配而归零。
 */

import { t } from "@/i18n";

/** 知网学术库 ID：学术期刊、学位论文、会议（排除报纸/年鉴/专利等非学术库） */
export const CNKI_CROSSIDS = "YSTT4HG0,LSTPFY1C,JUP3MUPD";

/** 检索框单次输入上限（知网前端限制） */
export const CNKI_EXPRESSION_MAX_LENGTH = 120;

const CNKI_CJK_RE = /[\u4e00-\u9fff]/;

export type CnkiField = "TKA" | "SU";

export interface CnkiQuery {
  /** 可直接粘进知网检索框的检索式 */
  expression: string;
  /** 检索项：TKA=篇关摘、SU=主题（对应知网 URL 的 korder 参数） */
  field: CnkiField;
  /** 从关键词里识别出的技术锚点（如 STM32/BERT），没有则为 null */
  anchor: string | null;
  /** 检索式用到的原始词条（未加引号），供界面逐词复制 */
  terms: string[];
}

export interface CnkiQueryOption extends CnkiQuery {
  id: "precise" | "balanced" | `subtopic-${number}`;
  label: string;
}

/** 按知网规则处理单个检索词：含空格/特殊符号时用半角引号包裹。 */
export function quoteCnkiTerm(term: string): string {
  if (!/[\s*+()/%=,'"-]/.test(term)) return term;
  if (!term.includes("'")) return `'${term}'`;
  if (!term.includes('"')) return `"${term}"`;
  return `'${term.split("'").join(" ")}'`;
}

/**
 * 识别检索词里的「技术锚点」：如 STM32微控制器 → STM32、BERT → BERT。
 * 实测：以锚点做 AND、再或多个概念词做 OR，命中精度远高于把长关键词直接或运算。
 */
export function extractCnkiAnchor(term: string): string | null {
  const trimmed = term.trim();
  if (!trimmed) return null;
  const tokens = trimmed.match(/[A-Za-z][A-Za-z0-9.+-]*/g) ?? [];
  const modelToken = tokens.find((token) => /\d/.test(token));
  if (modelToken) return modelToken;
  if (!CNKI_CJK_RE.test(trimmed) && tokens.length === 1 && tokens[0].length >= 2) {
    return tokens[0];
  }
  return null;
}

interface QueryTerm {
  /** 原始词（点击复制用的是它，不含引号） */
  raw: string;
  /** 按知网规则可能加过引号的词（拼检索式用） */
  quoted: string;
}

function toQueryTerms(terms: string[]): QueryTerm[] {
  return terms
    .map((term) => term.trim())
    .filter(Boolean)
    .map((raw) => ({ raw, quoted: quoteCnkiTerm(raw) }));
}

function pickWithinLimit(items: QueryTerm[], maxLength: number): QueryTerm[] {
  const picked: QueryTerm[] = [];
  let length = 0;
  for (const item of items) {
    if (!item.quoted) continue;
    const cost = picked.length ? 3 + item.quoted.length : item.quoted.length; // " + "
    if (picked.length && length + cost > maxLength) break;
    picked.push(picked.length ? item : { raw: item.raw.slice(0, maxLength), quoted: item.quoted.slice(0, maxLength) });
    length += cost;
  }
  return picked;
}

/** 精确检索：技术锚点 + 两个核心概念（篇关摘字段）；没有锚点时退化为宽泛检索。 */
export function buildPreciseQuery(terms: string[]): CnkiQuery {
  const cleaned = terms.map((term) => term.trim()).filter(Boolean);
  const anchorIndex = cleaned.findIndex((term) => extractCnkiAnchor(term) !== null);
  const anchor = anchorIndex >= 0 ? extractCnkiAnchor(cleaned[anchorIndex]) : null;
  if (anchor) {
    const picked: QueryTerm[] = [{ raw: anchor, quoted: anchor }];
    let length = anchor.length + 6; // " * ()"
    for (let index = 0; index < cleaned.length && picked.length < 3; index += 1) {
      const term = cleaned[index];
      if (index === anchorIndex || !CNKI_CJK_RE.test(term) || extractCnkiAnchor(term)) continue;
      const quoted = quoteCnkiTerm(term);
      const cost = picked.length > 1 ? 3 + quoted.length : quoted.length;
      if (picked.length > 1 && length + cost > CNKI_EXPRESSION_MAX_LENGTH) break;
      picked.push({ raw: term, quoted });
      length += cost;
    }
    if (picked.length > 1) {
      return {
        expression: `${anchor} * (${picked
          .slice(1)
          .map((item) => item.quoted)
          .join(" + ")})`,
        field: "TKA",
        anchor,
        terms: picked.map((item) => item.raw),
      };
    }
  }
  return buildBalancedQuery(terms);
}

/** 宽泛检索：全部关键词或运算（主题字段），召回优先。 */
export function buildBalancedQuery(terms: string[]): CnkiQuery {
  const picked = pickWithinLimit(toQueryTerms(terms), CNKI_EXPRESSION_MAX_LENGTH);
  return {
    expression: picked.map((item) => item.quoted).join(" + "),
    field: "SU",
    anchor: null,
    terms: picked.map((item) => item.raw),
  };
}

/** 子维度检索：每条子维度检索式单独跑（主题字段），用于复合课题拆检。 */
export function buildSubtopicQueries(subtopics: string[]): CnkiQueryOption[] {
  return subtopics
    .map((item) => item.trim())
    .filter(Boolean)
    .map((text, index) => {
      const tokens = text
        .split(/[\s,，；;、]+/)
        .map((term) => term.trim())
        .filter(Boolean);
      const picked = pickWithinLimit(toQueryTerms(tokens), CNKI_EXPRESSION_MAX_LENGTH);
      return {
        id: `subtopic-${index}` as const,
        label: t("tasks.cnki.subtopicLabel", { index: index + 1 }),
        expression: picked.map((item) => item.quoted).join(" + "),
        field: "SU" as CnkiField,
        anchor: null,
        terms: picked.map((item) => item.raw),
      };
    })
    .filter((item) => item.expression.length > 0);
}

/**
 * 三档检索式（P0）：精确、宽泛、以及每个子维度一条。
 * 去重保序：同一检索式只保留第一档。
 */
export function buildCnkiQueries(terms: string[], subtopics: string[] = []): CnkiQueryOption[] {
  const precise = buildPreciseQuery(terms);
  const options: CnkiQueryOption[] = [
    {
      ...precise,
      id: "precise",
      label: precise.anchor ? t("tasks.cnki.preciseLabel") : t("tasks.cnki.balancedLabel"),
    },
    { ...buildBalancedQuery(terms), id: "balanced", label: t("tasks.cnki.balancedLabel") },
    ...buildSubtopicQueries(subtopics).map((item) => ({ ...item, id: item.id })),
  ];
  const seen = new Set<string>();
  return options.filter((item) => {
    if (!item.expression) return false;
    const key = `${item.field}|${item.expression}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 知网检索 URL（korder 字段 + 学术库 crossids）。 */
export function cnkiUrl(query: Pick<CnkiQuery, "expression" | "field">): string {
  return `https://kns.cnki.net/kns8s/defaultresult/index?korder=${query.field}&kw=${encodeURIComponent(query.expression)}&crossids=${CNKI_CROSSIDS}`;
}
