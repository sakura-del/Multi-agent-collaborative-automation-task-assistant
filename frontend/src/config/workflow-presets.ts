import type { WorkflowPreset } from "@/api/types";
import { t } from "@/i18n";

/**
 * 工作流预设唯一配置源（Issue #32）。
 *
 * 表单创建页（TaskCreateForm）与侧栏全局入口（GlobalPromptEntry）共用这份定义，
 * 避免两处维护不同的默认参数或文案导致行为漂移。
 * 文本字段通过可枚举 getter 实时读取 i18n 词典，确保运行时语言切换立即生效。
 */
export interface WorkflowPresetOption {
  id: WorkflowPreset;
  label: string;
  shortLabel: string;
  description: string;
  topicPlaceholder: string;
  promptPlaceholder: string;
  /** 是否出现在侧栏极简一句话入口（需要大段粘贴草稿的预设默认不出现在侧栏） */
  allowGlobalPrompt?: boolean;
  defaults: {
    maxDocuments: number;
    verifyReferences: boolean;
  };
}

interface PresetBaseConfig {
  id: WorkflowPreset;
  dictKey:
    | "literature_review"
    | "gap_analysis"
    | "citation_verification"
    | "citation_snowball"
    | "thesis_proposal";
  allowGlobalPrompt: boolean;
  defaults: {
    maxDocuments: number;
    verifyReferences: boolean;
  };
}

const PRESET_CONFIGS: readonly PresetBaseConfig[] = [
  {
    id: "literature_review",
    dictKey: "literature_review",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 20,
      verifyReferences: false,
    },
  },
  {
    id: "research_gaps",
    dictKey: "gap_analysis",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 25,
      verifyReferences: true,
    },
  },
  {
    id: "verify_citations",
    dictKey: "citation_verification",
    allowGlobalPrompt: false,
    defaults: {
      maxDocuments: 20,
      verifyReferences: true,
    },
  },
  {
    id: "citation_snowballing",
    dictKey: "citation_snowball",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 30,
      verifyReferences: true,
    },
  },
  {
    id: "thesis_proposal",
    dictKey: "thesis_proposal",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 20,
      verifyReferences: true,
    },
  },
] as const;

/** 构建带响应式文案 getter 的工作流预设对象，兼顾直接解构与语言热切换。 */
function createPresetOption(config: PresetBaseConfig): WorkflowPresetOption {
  const prefix = `tasks.presets.${config.dictKey}`;
  return {
    id: config.id,
    get label(): string {
      return t(`${prefix}.label`);
    },
    get shortLabel(): string {
      return t(`${prefix}.shortLabel`);
    },
    get description(): string {
      return t(`${prefix}.desc`);
    },
    get topicPlaceholder(): string {
      return t(`${prefix}.topicPlaceholder`);
    },
    get promptPlaceholder(): string {
      return t(`${prefix}.promptPlaceholder`);
    },
    allowGlobalPrompt: config.allowGlobalPrompt,
    defaults: config.defaults,
  };
}

export const WORKFLOW_PRESETS: readonly WorkflowPresetOption[] = PRESET_CONFIGS.map(
  createPresetOption,
);

export const GLOBAL_PROMPT_PRESETS: readonly WorkflowPresetOption[] =
  WORKFLOW_PRESETS.filter((preset) => preset.allowGlobalPrompt !== false);

export const DEFAULT_WORKFLOW_PRESET: WorkflowPreset = "literature_review";

/** 获取当前语言下的全部工作流预设列表。 */
export function getWorkflowPresets(): WorkflowPresetOption[] {
  return WORKFLOW_PRESETS.map((preset) => ({ ...preset }));
}

export function getWorkflowPreset(id?: string | null): WorkflowPresetOption {
  return (
    WORKFLOW_PRESETS.find((preset) => preset.id === id) ?? WORKFLOW_PRESETS[0]
  );
}
