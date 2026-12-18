import { t } from "@/i18n";

/**
 * 自定义论文抽取表预设列模板（Issue #36）。
 */

export interface ExtractionColumnSpec {
  key: string;
  label: string;
  prompt: string;
}

export interface ExtractionTemplate {
  id: string;
  label: string;
  columns: ExtractionColumnSpec[];
}

/** 根据当前界面语言动态生成预设列模板，支持运行时热切换。 */
export function getExtractionTemplates(): readonly ExtractionTemplate[] {
  return [
    {
      id: "empirical",
      label: t("research.extraction.presets.empirical.label"),
      columns: [
        {
          key: "study_design",
          label: t("research.extraction.presets.empirical.columns.study_design.label"),
          prompt: t("research.extraction.presets.empirical.columns.study_design.prompt"),
        },
        {
          key: "sample_size",
          label: t("research.extraction.presets.empirical.columns.sample_size.label"),
          prompt: t("research.extraction.presets.empirical.columns.sample_size.prompt"),
        },
        {
          key: "intervention",
          label: t("research.extraction.presets.empirical.columns.intervention.label"),
          prompt: t("research.extraction.presets.empirical.columns.intervention.prompt"),
        },
        {
          key: "primary_outcome",
          label: t("research.extraction.presets.empirical.columns.primary_outcome.label"),
          prompt: t("research.extraction.presets.empirical.columns.primary_outcome.prompt"),
        },
        {
          key: "limitations",
          label: t("research.extraction.presets.empirical.columns.limitations.label"),
          prompt: t("research.extraction.presets.empirical.columns.limitations.prompt"),
        },
      ],
    },
    {
      id: "ml_paper",
      label: t("research.extraction.presets.ml_paper.label"),
      columns: [
        {
          key: "method",
          label: t("research.extraction.presets.ml_paper.columns.method.label"),
          prompt: t("research.extraction.presets.ml_paper.columns.method.prompt"),
        },
        {
          key: "datasets",
          label: t("research.extraction.presets.ml_paper.columns.datasets.label"),
          prompt: t("research.extraction.presets.ml_paper.columns.datasets.prompt"),
        },
        {
          key: "baselines",
          label: t("research.extraction.presets.ml_paper.columns.baselines.label"),
          prompt: t("research.extraction.presets.ml_paper.columns.baselines.prompt"),
        },
        {
          key: "metrics",
          label: t("research.extraction.presets.ml_paper.columns.metrics.label"),
          prompt: t("research.extraction.presets.ml_paper.columns.metrics.prompt"),
        },
        {
          key: "code_url",
          label: t("research.extraction.presets.ml_paper.columns.code_url.label"),
          prompt: t("research.extraction.presets.ml_paper.columns.code_url.prompt"),
        },
      ],
    },
  ];
}

/** 保持与既有导入兼容的只读数组 Proxy，按当前语言动态读取模板文案。 */
export const EXTRACTION_TEMPLATES: readonly ExtractionTemplate[] = new Proxy(
  [] as ExtractionTemplate[],
  {
    get(_target, prop) {
      const current = getExtractionTemplates();
      const value = Reflect.get(current, prop, current);
      return typeof value === "function" ? value.bind(current) : value;
    },
    has(_target, prop) {
      return prop in getExtractionTemplates();
    },
    ownKeys() {
      return Reflect.ownKeys(getExtractionTemplates());
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Reflect.getOwnPropertyDescriptor(getExtractionTemplates(), prop);
    },
  },
);
