import type { WorkflowPreset } from "@/api/types";

/**
 * 工作流预设唯一配置源（Issue #32）。
 *
 * 表单创建页（TaskCreateForm）与侧栏全局入口（GlobalPromptEntry）共用这份定义，
 * 避免两处维护不同的默认参数或文案导致行为漂移。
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

export const WORKFLOW_PRESETS: readonly WorkflowPresetOption[] = [
  {
    id: "literature_review",
    label: "文献综述",
    shortLabel: "文献综述",
    description: "按主题系统检索文献、抽取证据并撰写带可回溯引用的综述正文。",
    topicPlaceholder: "例如：检索增强生成与多智能体协作的质量评估",
    promptPlaceholder: "一句话开始一篇综述…",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 20,
      verifyReferences: false,
    },
  },
  {
    id: "research_gaps",
    label: "研究空白分析",
    shortLabel: "研究空白",
    description: "重点挖掘证据薄弱点、结论冲突与未充分研究的问题，辅助选题与立项。",
    topicPlaceholder: "例如：多模态大语言模型在医学影像诊断中的研究空白与争议",
    promptPlaceholder: "输入研究方向，挖掘尚未解决的研究空白…",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 25,
      verifyReferences: true,
    },
  },
  {
    id: "verify_citations",
    label: "验证引用",
    shortLabel: "验证引用",
    description: "粘贴已有草稿或勾选知识库文档，直接核验参考文献真实性、撤稿风险与论断支撑度。",
    topicPlaceholder: "例如：论文初稿第 2 章引用核验（留空将自动命名）",
    promptPlaceholder: "粘贴待核验草稿…",
    allowGlobalPrompt: false,
    defaults: {
      maxDocuments: 20,
      verifyReferences: true,
    },
  },
  {
    id: "citation_snowballing",
    label: "引文滚雪球",
    shortLabel: "引文滚雪球",
    description: "以种子论文为起点，通过 OpenAlex 双向追踪参考文献与后续施引工作。",
    topicPlaceholder: "例如：以 Lewis et al. (2020) 为种子追踪 RAG 方法演进",
    promptPlaceholder: "输入种子论文主题，沿引文网络滚雪球追踪…",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 30,
      verifyReferences: true,
    },
  },
  {
    id: "thesis_proposal",
    label: "开题报告",
    shortLabel: "开题",
    description: "按高校开题规范生成三段式开题报告，自动绘制技术路线图与进度三线表。",
    topicPlaceholder: "例如：基于 STM32 的低功耗运动手环心率监测系统设计",
    promptPlaceholder: "一句话描述论文选题，生成开题报告…",
    allowGlobalPrompt: true,
    defaults: {
      maxDocuments: 20,
      verifyReferences: true,
    },
  },
] as const;

export const GLOBAL_PROMPT_PRESETS: readonly WorkflowPresetOption[] =
  WORKFLOW_PRESETS.filter((preset) => preset.allowGlobalPrompt !== false);

export const DEFAULT_WORKFLOW_PRESET: WorkflowPreset = "literature_review";

export function getWorkflowPreset(id?: string | null): WorkflowPresetOption {
  return (
    WORKFLOW_PRESETS.find((preset) => preset.id === id) ?? WORKFLOW_PRESETS[0]
  );
}

/**
 * 科研指挥台 6 枚预设磁贴（UI 展示层，含第 6 项「学术翻译/润色」引导至会话内核）。
 * 不修改 WORKFLOW_PRESETS 本体，以保持后端 TaskCreate schema 与已有 E2E 契约兼容。
 */
export type CommandHubTileId = WorkflowPreset | "paper_translation";

export interface CommandHubTileMeta {
  id: CommandHubTileId;
  label: string;
  subtitle: string;
  placeholder: string;
  /** 点击后带出的默认快捷启动模板（当快速输入框为空时用于引导或预填） */
  starterPrompt: string;
  /** true 表示直接唤起底部 AI 会话，而非创建后端任务 */
  routeToChat?: boolean;
}

export const COMMAND_HUB_TILES: readonly CommandHubTileMeta[] = [
  {
    id: "literature_review",
    label: "文献综述",
    subtitle: "系统检索、证据抽取与可溯源综述成稿",
    placeholder: "输入综述研究主题（如：多模态 RAG 幻觉缓解机制系统综述）…",
    starterPrompt: "人工智能在临床诊断中的系统性文献综述与证据审计",
  },
  {
    id: "research_gaps",
    label: "研究空白",
    subtitle: "识别领域争议、证据薄弱点与创新假设",
    placeholder: "输入拟探索的研究方向，定位尚未充分验证的研究空白…",
    starterPrompt: "检索增强生成（RAG）在垂直领域的可信度空白分析",
  },
  {
    id: "verify_citations",
    label: "引文核验",
    subtitle: "交叉比对 Crossref 与 PubMed 核验引文真伪",
    placeholder: "粘贴待核验的论文段落（≥20 字），或点击打开高级配置勾选知识库文档…",
    starterPrompt: "核验以下草稿论断与文献引用之间的忠实度一致性",
  },
  {
    id: "citation_snowballing",
    label: "引文滚雪球",
    subtitle: "基于种子论文双向追踪施引与参考文献网络",
    placeholder: "输入研究课题或附带种子论文 DOI（如 10.1038/...）…",
    starterPrompt: "基于种子文献追踪近五年双向引文演化脉络",
  },
  {
    id: "thesis_proposal",
    label: "开题报告",
    subtitle: "按高校规范生成研究现状、技术路线与引文",
    placeholder: "输入学位论文开题题目，生成三段式开题报告草稿…",
    starterPrompt: "多智能体协同文献分析系统的研究设计与开题方案",
  },
  {
    id: "paper_translation",
    label: "外文精译",
    subtitle: "多语种学术论文语义精译与专业术语对齐",
    placeholder: "粘贴外文摘要或段落，启动学术级精译与核心术语中英对照…",
    starterPrompt: "请将以下外文学术论文段落进行高保真中文精译，并附上核心专业术语中英对照：\n",
    routeToChat: true,
  },
] as const;
