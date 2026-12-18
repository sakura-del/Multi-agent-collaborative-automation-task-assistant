/**
 * 来源质量（Issue #31 Phase 1）的纯函数工具。
 *
 * 放在 utils 而不是组件里，是因为「解析后端质量字段」与「正文角标标红」
 * 都需要独立单测：这两件事一旦悄悄退化，用户看到的是「没有撤稿警示」——
 * 比报错更危险。
 */
import type { QualityFlag, SourceType } from "@/api/types";
import { isEnglishLocale } from "@/i18n";

/* i18n-ignore-start */
const QUALITY_FLAG_LABELS_ZH: Record<QualityFlag, string> = {
  retracted: "已撤稿",
  preprint: "预印本",
  low_citation: "低被引",
};
/* i18n-ignore-end */

const QUALITY_FLAG_LABELS_EN: Record<QualityFlag, string> = {
  retracted: "Retracted",
  preprint: "Preprint",
  low_citation: "Low Citations",
};

export const QUALITY_FLAG_LABELS: Record<QualityFlag, string> = new Proxy(
  QUALITY_FLAG_LABELS_ZH,
  {
    get(_, prop: QualityFlag) {
      return (isEnglishLocale() ? QUALITY_FLAG_LABELS_EN : QUALITY_FLAG_LABELS_ZH)[prop];
    },
  },
);

const QUALITY_FLAG_VALUES: readonly QualityFlag[] = ["retracted", "preprint", "low_citation"];
const SOURCE_TYPE_VALUES: readonly SourceType[] = ["peer_reviewed", "preprint", "other"];

/** 把后端可能传入的任意值解析成合法标记列表（去重、保持后端顺序）。 */
export function parseQualityFlags(value: unknown): QualityFlag[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<QualityFlag>();
  for (const item of value) {
    if (typeof item === "string" && (QUALITY_FLAG_VALUES as readonly string[]).includes(item)) {
      seen.add(item as QualityFlag);
    }
  }
  return [...seen];
}

/** 来源类型：非法/缺失 → null（不猜）。 */
export function parseSourceType(value: unknown): SourceType | null {
  return typeof value === "string" && (SOURCE_TYPE_VALUES as readonly string[]).includes(value)
    ? (value as SourceType)
    : null;
}

/** 从参考文献条目里收集「已撤稿」的序号（正文角标标红用）。 */
export function retractedIndices(
  entries: readonly {
    index: number;
    is_retracted?: boolean | null;
    quality_flags?: readonly string[] | null;
  }[],
): number[] {
  return entries
    .filter(
      (entry) =>
        entry.is_retracted === true || Boolean(entry.quality_flags?.includes("retracted")),
    )
    .map((entry) => entry.index);
}

const CITATION_MARKER_RE = /\[E(\d+)\]/g;
/** 连续重复的同一角标：`[E1] [E1] [E1]` / `[E1][E1]`（Issue #78 #3）。 */
const DUPLICATE_MARKER_RE = /(\[E\d+\])(?:\s*\1)+/g;
/** 内部证据编号（含区间 `[E1]-[E3]`），只用于联动，不该出现在读者可见文本里。 */
const INTERNAL_MARKER_RE = /\[E\d+\](?:[ \t]*[-–][ \t]*\[E\d+\])?/g;
/** 中日韩文字：移除内部编号后不要留下「结论 与」这类空格（Issue #78 #3）。 */
const CJK_CHAR = "\\u3400-\\u4dbf\\u4e00-\\u9fff";
const CJK_SPACE_RE = new RegExp(`([${CJK_CHAR}])[ \\t]+(?=[${CJK_CHAR}])`, "g");

/**
 * 移除内部证据编号（Issue #78 #3）。
 *
 * 摘要/证据片段里的 `[E1]`、`[E1]-[E3]` 是给系统联动的内部序号；在「来源核验」
 * 抽屉里读者看到的是这段原文，混入内部编号只会让人困惑。移除后顺手收拢
 * 中文之间的多余空格与标点前空格，避免留下「结论 ，」这种排版瑕疵。
 */
export function stripCitationMarkers(text: string): string {
  if (!text) {
    return text;
  }
  return text
    .replace(INTERNAL_MARKER_RE, " ")
    .replace(CJK_SPACE_RE, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([，。；：、,.!?！？])/g, "$1")
    .trim();
}

/**
 * 折叠连续重复的引用角标（Issue #78 #3）。
 *
 * 模型汇总段落常把同一篇文献连写多遍（`[E1][E1][E1]`），读者只看到一串重复编号。
 * 只折叠**紧挨着**的重复项；`[E1]……[E1]` 这种中间隔了正文的保留，因为它表达的是
 * 两处独立引用。
 */
export function collapseDuplicateCitationMarkers(html: string): string {
  if (!html) {
    return html;
  }
  return html.replace(DUPLICATE_MARKER_RE, "$1");
}

export interface CitationMarkerOptions {
  /** 已撤稿文献的序号集合：这些角标用红色强警示样式 */
  retracted?: Iterable<number>;
}

/**
 * 把正文 HTML 里的 `[En]` 角标换成可点击按钮（Issue #31 Phase 2）。
 *
 * 输入必须是 `renderMarkdown` 消毒后的 HTML：本函数只插入固定 class 的
 * `<button>`，不引入任何用户可控的标签/属性（序号只接受纯数字）。
 * 点击由 `TaskResult` 的事件委托处理，打开右侧「来源核验」抽屉。
 *
 * 显示为数字角标 `[1]`（Issue #78 #3：`[E1]` 的 E 是内部编号，暴露给读者没有意义），
 * 但 `data-cite` 仍是内部序号，点击联动不受影响。
 *
 * 为什么是按钮而不是 span：键盘用户要能聚焦并用 Enter 打开；
 * 已撤稿角标复用同一元素、只换配色，避免「红角标不可点、可点角标不红」。
 *
 * @param html 消毒后的正文 HTML
 * @param options 撤稿序号集合
 */
export function decorateCitationMarkers(html: string, options: CitationMarkerOptions = {}): string {
  const retracted = new Set([...options.retracted ?? []].filter((value) => Number.isFinite(value)));
  if (!html) {
    return html;
  }
  return collapseDuplicateCitationMarkers(html).replace(
    CITATION_MARKER_RE,
    (_match, rawIndex: string) => {
      const index = Number(rawIndex);
      const isRetracted = retracted.has(index);
      const classes =
        "citation-marker inline cursor-pointer rounded-[2px] px-0.5 font-semibold transition-colors " +
        (isRetracted ? "bg-destructive/10 text-destructive" : "text-primary hover:bg-primary/10");
      const title = isRetracted
        ? isEnglishLocale()
          ? "Retracted paper: click to inspect source and claim verification"
          : "该文献已被撤稿：点击查看来源与论断核验" // i18n-ignore
        : isEnglishLocale()
          ? `Inspect source & claim verification for [${index}]`
          : `查看 [${index}] 的来源与论断核验`; // i18n-ignore
      const testAttr = isRetracted
        ? ' data-test="retracted-citation"'
        : ' data-test="citation-marker"';
      return (
        `<button type="button" class="${classes}" data-cite="${index}" title="${title}"` +
        `${testAttr}>[${index}]</button>`
      );
    },
  );
}
