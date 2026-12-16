import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

import TaskResult from "@/components/tasks/TaskResult.vue";
import ReferenceVerificationPanel from "@/components/tasks/ReferenceVerificationPanel.vue";
import { MANUSCRIPT_REVIEW_PREFILL_KEY } from "@/utils/prompt-router";
import type {
  Artifact,
  BibliographyEntry,
  ReferenceVerificationSummary,
  ReviewReport,
} from "@/api/types";

const downloadArtifact = vi.fn();
const fillMatrixGap = vi.fn();
const renderTemplateMock = vi.fn();
const downloadLatexBundle = vi.fn();
const getSurveyDiagrams = vi.fn();
const getIdeaCards = vi.fn();
const generateIdeaCards = vi.fn();
const saveReferencesToLibrary = vi.fn();
vi.mock("@/api/tasks", () => ({
  taskApi: {
    list: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    approve: vi.fn(),
    control: vi.fn(),
    events: vi.fn(),
    wsTicket: vi.fn(),
    downloadArtifact: (...args: unknown[]) => downloadArtifact(...args),
    fillMatrixGap: (...args: unknown[]) => fillMatrixGap(...args),
    downloadLatexBundle: (...args: unknown[]) => downloadLatexBundle(...args),
    getSurveyDiagrams: (...args: unknown[]) => getSurveyDiagrams(...args),
    getIdeaCards: (...args: unknown[]) => getIdeaCards(...args),
    generateIdeaCards: (...args: unknown[]) => generateIdeaCards(...args),
    saveReferencesToLibrary: (...args: unknown[]) => saveReferencesToLibrary(...args),
  },
}));
vi.mock("@/api/templates", () => ({
  renderTemplate: (...args: unknown[]) => renderTemplateMock(...args),
}));

function artifact(kind: "markdown" | "docx"): Artifact {
  return {
    artifact_id: kind === "markdown" ? "md-1" : "docx-1",
    kind,
    filename: `review.${kind === "markdown" ? "md" : "docx"}`,
    download_name: `文献综述.${kind === "markdown" ? "md" : "docx"}`,
    size: 1024,
    sha256: "a".repeat(64),
    created_at: "2026-10-18T04:00:00Z",
  };
}

function report(overrides: Partial<ReviewReport> = {}): ReviewReport {
  return {
    final_markdown: "# 检索增强生成综述\n\n[E1] 结论",
    bibliography: [
      { index: 1, title: "RAG 评估", source_url: "https://arxiv.org/abs/2401.00001v1" },
      { index: 2, title: "危险链接", source_url: "javascript:alert(1)" },
      { index: 3, title: "无链接" },
    ],
    scores: { citation_traceability: 0.96, quality: 0.88 },
    issues: ["第 2 节引用密度偏低"],
    stats: { documents: 10, node_count: 7 },
    ...overrides,
  };
}

function mountResult(overrides: Record<string, unknown> = {}) {
  return mount(TaskResult, {
    props: {
      taskId: "task-1",
      report: report(),
      artifacts: [artifact("markdown"), artifact("docx")],
      ...overrides,
    },
  });
}

async function openMoreMenu(wrapper: ReturnType<typeof mountResult>) {
  await wrapper.get('[data-test="result-more-menu-trigger"]').trigger("click");
}

async function expandPaperAndRail(wrapper: ReturnType<typeof mountResult>) {
  if (wrapper.find('[data-test="expand-article-inline"]').exists()) {
    await wrapper.get('[data-test="expand-article-inline"]').trigger("click");
  }
  if (!wrapper.find('[data-test="evidence-rail"]').exists()) {
    await openMoreMenu(wrapper);
    await wrapper.get('[data-test="toggle-evidence-rail"]').trigger("click");
  }
}

async function mountExpandedResult(overrides: Record<string, unknown> = {}) {
  const wrapper = mountResult(overrides);
  await expandPaperAndRail(wrapper);
  return wrapper;
}

describe("TaskResult", () => {
  beforeEach(() => {
    downloadArtifact.mockReset();
    URL.createObjectURL = vi.fn(() => "blob:mock");
    URL.revokeObjectURL = vi.fn();
    downloadLatexBundle.mockReset();
    getSurveyDiagrams.mockReset();
    getSurveyDiagrams.mockResolvedValue({ task_id: "task-1", diagrams: [] });
    getIdeaCards.mockReset();
    getIdeaCards.mockResolvedValue({ task_id: "task-1", cards: [], generated_at: "" });
    generateIdeaCards.mockReset();
    saveReferencesToLibrary.mockReset();
  });

  it("Stage 5A：默认首屏呈现精炼句级彩色果冻核验流与汇总微晶条，隐藏长文墙与证据尾巴", async () => {
    const wrapper = mountResult({
      showShareButton: true,
      report: report({
        claim_checks: [
          {
            claim_id: "c-1",
            sentence_text: "大语言模型敏感度达 91.4% [E1]",
            cited_ref_ids: ["E1"],
            verdict: "supported",
            confidence: 0.94,
            rationale: "表 2 支持",
            evidence_scope: "full_text",
          },
        ],
      }),
    });

    expect(wrapper.find('[data-test="claim-stream-0"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="claim-summary-strip"]').text()).toContain("已核验 1 条论断");
    expect(wrapper.find('[data-test="task-share-button"]').text()).toContain("公开分享");
    expect(wrapper.find('[data-test="result-markdown"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="evidence-rail"]').exists()).toBe(false);

    await openMoreMenu(wrapper);
    await wrapper.get('[data-test="toggle-annotation"]').trigger("click");
    expect(wrapper.emitted("toggleAnnotation")).toHaveLength(1);
    wrapper.unmount();
  });

  it("renders the final markdown as text, never as HTML", async () => {
    const wrapper = await mountExpandedResult({
      report: report({ final_markdown: "# 标题\n<script>alert(1)</script>" }),
    });

    expect(wrapper.find('[data-test="result-markdown"]').text()).toContain("<script>");
    expect(wrapper.find("script").exists()).toBe(false);
  });

  it("allows only http(s) bibliography links", async () => {
    const wrapper = await mountExpandedResult();
    const links = wrapper.findAll('[data-test^="bibliography-link-"]');

    expect(links).toHaveLength(1);
    expect(links[0].attributes("href")).toBe("https://arxiv.org/abs/2401.00001v1");
    // javascript: 链接退化为纯文本，不生成 <a>
    expect(wrapper.find('[data-test="bibliography-item-2"]').find("a").exists()).toBe(false);
    expect(wrapper.find('[data-test="bibliography-item-2"]').text()).toContain("危险链接");
  });

  it("places the reading sheet before the evidence rail", async () => {
    const wrapper = await mountExpandedResult();
    const paper = wrapper.find('[data-test="result-paper"]');
    const rail = wrapper.find('[data-test="evidence-rail"]');

    expect(paper.exists()).toBe(true);
    expect(rail.exists()).toBe(true);
    expect(
      paper.element.compareDocumentPosition(rail.element) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("labels quality scores in human-readable form", async () => {
    const wrapper = await mountExpandedResult();
    const scores = wrapper.find('[data-test="result-scores"]');

    expect(scores.text()).toContain("引用可追溯性");
    expect(scores.text()).toContain("96");
    expect(scores.text()).toContain("质量");
  });

  it("exposes only real score values on meter elements", async () => {
    const wrapper = await mountExpandedResult();
    const meters = wrapper.findAll('[role="meter"]');

    expect(meters).toHaveLength(2);
    expect(meters[0].attributes("aria-valuenow")).toBe("96");
    expect(meters[0].attributes("aria-label")).toBe("引用可追溯性");
    expect(meters[1].attributes("aria-valuenow")).toBe("88");
  });

  it.each([1.4, -0.1, "bad", null, "", false, true])("marks an invalid score as unavailable instead of inventing a meter: %s", async (value) => {
    const wrapper = await mountExpandedResult({
      report: report({
        scores: { citation_traceability: value as unknown as number, quality: 0.88 },
      }),
    });

    const meters = wrapper.findAll('[role="meter"]');
    expect(meters).toHaveLength(1);
    expect(meters[0].attributes("aria-valuenow")).toBe("88");
    expect(wrapper.find('[data-test="result-score-unavailable"]').text()).toContain("不可用");
    expect(wrapper.html()).not.toContain('aria-valuenow="140"');
  });

  it("shows an explicit empty state when no scores are available", async () => {
    const wrapper = await mountExpandedResult({ report: report({ scores: {} }) });
    expect(wrapper.find('[data-test="result-scores-empty"]').text()).toContain("暂无评分");
    expect(wrapper.findAll('[role="meter"]')).toHaveLength(0);
  });

  it("shows an explicit empty state when no bibliography is available", async () => {
    const wrapper = await mountExpandedResult({ report: report({ bibliography: [] }) });
    expect(wrapper.find('[data-test="result-bibliography-empty"]').text()).toContain(
      "暂无参考文献"
    );
    expect(wrapper.text()).not.toContain("0 ENTRIES");
  });

  it("lists review issues", async () => {
    const wrapper = await mountExpandedResult();
    expect(wrapper.find('[data-test="result-issues"]').text()).toContain("第 2 节引用密度偏低");
  });

  it("downloads via server artifact ids and revokes the object URL", async () => {
    downloadArtifact.mockResolvedValue({ blob: new Blob(["x"]), filename: "文献综述.md" });
    const wrapper = mountResult();

    await openMoreMenu(wrapper);
    await wrapper.find('[data-test="download-markdown"]').trigger("click");
    await wrapper.vm.$nextTick();

    expect(downloadArtifact).toHaveBeenCalledWith("task-1", "md-1");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock");
  });

  it("uses the DOCX artifact id for the second command", async () => {
    downloadArtifact.mockResolvedValue({ blob: new Blob(["x"]), filename: "文献综述.docx" });
    const wrapper = mountResult();

    await wrapper.find('[data-test="download-docx"]').trigger("click");
    await wrapper.vm.$nextTick();

    expect(downloadArtifact).toHaveBeenCalledWith("task-1", "docx-1");
  });

  it("disables a download command when its artifact is missing", async () => {
    const wrapper = mountResult({ artifacts: [artifact("markdown")] });

    expect(wrapper.find('[data-test="download-docx"]').attributes("disabled")).toBeDefined();
    await openMoreMenu(wrapper);
    expect(wrapper.find('[data-test="download-markdown"]').attributes("disabled")).toBeUndefined();
  });
});

// ===== 引用真实性核验集成（Issue #3 遗留项 / 计划 §1.2）=====

function verificationSummary(
  overrides: Partial<ReferenceVerificationSummary> = {}
): ReferenceVerificationSummary {
  return {
    total: 3,
    verified: 1,
    metadata_mismatch: 1,
    not_found: 1,
    unverified: 0,
    cached_hits: 1,
    dropped: 0,
    intercepted: false,
    ...overrides,
  };
}

describe("TaskResult · 引用核验集成", () => {
  it("passes the parsed summary and per-entry verdicts to the panel", async () => {
    const summary = verificationSummary();
    const wrapper = await mountExpandedResult({
      report: report({
        stats: { documents: 10, reference_verification: summary },
        bibliography: [
          { index: 1, title: "已验证文献", verification_status: "verified" },
          { index: 2, title: "元数据不符文献", verification_status: "metadata_mismatch" },
          { index: 3, title: "未核验文献" },
        ],
      }),
    });

    const panel = wrapper.findComponent(ReferenceVerificationPanel);
    expect(panel.exists()).toBe(true);
    expect(panel.props("summary")).toEqual({ ...summary, cn_source_unverified: 0 });
    expect(panel.props("entries")).toEqual([
      { index: 1, title: "已验证文献", url: null, verification_status: "verified", is_retracted: null },
      { index: 2, title: "元数据不符文献", url: null, verification_status: "metadata_mismatch", is_retracted: null },
      { index: 3, title: "未核验文献", url: null, verification_status: null, is_retracted: null },
    ]);
  });

  it("maps retraction state from the report into panel entries", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        stats: { reference_verification: verificationSummary() },
        bibliography: [
          { index: 1, title: "撤稿文献", is_retracted: true },
          { index: 2, title: "未标记文献", is_retracted: false },
          { index: 3, title: "未知文献", is_retracted: null },
        ],
      }),
    });

    const entries = wrapper
      .findComponent(ReferenceVerificationPanel)
      .props("entries") as BibliographyEntry[];

    expect(entries.map((entry) => entry.is_retracted)).toEqual([true, false, null]);
  });

  it("renders the panel above the existing bibliography list", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        stats: { reference_verification: verificationSummary() },
      }),
    });

    const panelElement = wrapper.findComponent(ReferenceVerificationPanel).element;
    const listElement = wrapper.find('[data-test="result-bibliography"]').element;
    expect(
      panelElement.compareDocumentPosition(listElement) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("passes null when the task has no reference_verification stats", async () => {
    const wrapper = await mountExpandedResult();
    const panel = wrapper.findComponent(ReferenceVerificationPanel);

    expect(panel.exists()).toBe(true);
    expect(panel.props("summary")).toBeNull();
    expect(panel.props("entries")).toEqual([
      { index: 1, title: "RAG 评估", url: "https://arxiv.org/abs/2401.00001v1", verification_status: null, is_retracted: null },
      { index: 2, title: "危险链接", url: null, verification_status: null, is_retracted: null },
      { index: 3, title: "无链接", url: null, verification_status: null, is_retracted: null },
    ]);
  });

  it.each([
    ["非对象", "verification"],
    ["缺字段", { verified: 1, total: 1 }],
    ["计数非数字", { ...verificationSummary(), verified: "1" }],
    ["intercepted 非布尔", { ...verificationSummary(), intercepted: "no" }],
  ])("treats a malformed summary as missing: %s", async (_label, value) => {
    const wrapper = await mountExpandedResult({
      report: report({ stats: { documents: 10, reference_verification: value } }),
    });

    expect(wrapper.findComponent(ReferenceVerificationPanel).props("summary")).toBeNull();
  });

  it("keeps unknown verification_status values as null", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        stats: { reference_verification: verificationSummary() },
        bibliography: [
          { index: 1, title: "未知状态", verification_status: "bogus" },
          { index: 2, title: "数字状态", verification_status: 7 },
        ],
      }),
    });

    const entries = wrapper.findComponent(ReferenceVerificationPanel).props("entries") as Array<{
      verification_status: string | null;
    }>;
    expect(entries.map((entry) => entry.verification_status)).toEqual([null, null]);
  });

  it("accepts every backend verdict value", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        stats: { reference_verification: verificationSummary() },
        bibliography: [
          { index: 1, title: "a", verification_status: "verified" },
          { index: 2, title: "b", verification_status: "metadata_mismatch" },
          { index: 3, title: "c", verification_status: "not_found" },
          { index: 4, title: "d", verification_status: "unverified" },
          { index: 5, title: "e", verification_status: "cn_source_unverified" },
        ],
      }),
    });

    const entries = wrapper.findComponent(ReferenceVerificationPanel).props("entries") as Array<{
      verification_status: string | null;
    }>;
    expect(entries.map((entry) => entry.verification_status)).toEqual([
      "verified",
      "metadata_mismatch",
      "not_found",
      "unverified",
      "cn_source_unverified",
    ]);
  });

  it("surfaces the Chinese-source count from the summary", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        stats: {
          reference_verification: verificationSummary({
            total: 1,
            verified: 0,
            metadata_mismatch: 0,
            not_found: 0,
            unverified: 0,
            cn_source_unverified: 1,
          }),
        },
        bibliography: [
          { index: 1, title: "检索增强生成在软件工程中的应用综述", verification_status: "cn_source_unverified" },
        ],
      }),
    });

    const panel = wrapper.findComponent(ReferenceVerificationPanel);
    expect(panel.props("summary")).toEqual(
      expect.objectContaining({ cn_source_unverified: 1 })
    );
    expect(
      wrapper.find('[data-test="verification-count-cn_source_unverified"]').text()
    ).toContain("中文源·未核验");
    const legacy = await mountExpandedResult({
      report: report({ stats: { reference_verification: verificationSummary() } }),
    });
    expect(
      legacy.find('[data-test="verification-count-cn_source_unverified"]').exists()
    ).toBe(false);
  });

  it("renders the real panel badges while keeping the bibliography list intact", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        stats: { reference_verification: verificationSummary() },
        bibliography: [
          { index: 1, title: "已验证文献", verification_status: "verified" },
          { index: 2, title: "未核验文献" },
        ],
      }),
    });

    expect(wrapper.find('[data-test="verification-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="verification-count-verified"]').text()).toContain("1");
    expect(wrapper.find('[data-test="bibliography-verdict-1"]').text()).toBe("已验证");
    expect(wrapper.find('[data-test="bibliography-verdict-2"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test^="bibliography-item-"]')).toHaveLength(2);
  });

  it("shows the explicit empty state when the task skipped verification", async () => {
    const wrapper = await mountExpandedResult();

    expect(wrapper.find('[data-test="verification-empty"]').text()).toContain(
      "本次任务未做外部引用核验"
    );
    expect(wrapper.find('[data-test="verification-summary"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="bibliography-verdict-1"]').exists()).toBe(false);
  });

  it("warns about retracted references and highlights their citation markers", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        final_markdown: "# 综述\n\n论断一 [E1]，论断二 [E2]。",
        bibliography: [
          {
            index: 1,
            title: "撤稿文献",
            is_retracted: true,
            quality_flags: ["retracted", "preprint"],
            retraction_reason: "数据不可复现",
            retraction_notice_doi: "10.1234/notice",
          },
          { index: 2, title: "正常文献", is_retracted: false },
        ],
      }),
    });

    const banner = wrapper.find('[data-test="retracted-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("1 篇已撤稿文献");
    expect(banner.text()).toContain("数据不可复现");
    expect(banner.text()).toContain("10.1234/notice");

    const highlighted = wrapper.findAll('[data-test="retracted-citation"]');
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0].text()).toBe("[1]");
    expect(wrapper.find('[data-test="result-markdown"]').text()).toContain("[2]");
  });

  it("does not warn or highlight when no reference is retracted", () => {
    const wrapper = mountResult({
      report: report({ bibliography: [{ index: 1, title: "正常文献", is_retracted: false }] }),
    });

    expect(wrapper.find('[data-test="retracted-banner"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="retracted-citation"]')).toHaveLength(0);
  });

  it("renders quality badges per reference and aggregated counts in the panel", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        stats: {
          reference_verification: verificationSummary({ retracted: 1, preprint: 2, low_citation: 1 }),
        },
        bibliography: [
          {
            index: 1,
            title: "预印本且低被引",
            quality_flags: ["preprint", "low_citation"],
            cited_by_count: 2,
          },
        ],
      }),
    });

    expect(wrapper.find('[data-test="bibliography-flag-1-preprint"]').text()).toBe("预印本");
    expect(wrapper.find('[data-test="bibliography-flag-1-low_citation"]').text()).toContain("2 次");
    expect(wrapper.find('[data-test="quality-count-retracted"]').text()).toContain("1");
    expect(wrapper.find('[data-test="quality-count-preprint"]').text()).toContain("2");
    expect(wrapper.find('[data-test="quality-count-low_citation"]').text()).toContain("1");
  });

  it("hides quality counts when the summary has none (old report format)", async () => {
    const wrapper = await mountExpandedResult({
      report: report({ stats: { reference_verification: verificationSummary() } }),
    });

    expect(wrapper.find('[data-test="quality-summary"]').exists()).toBe(false);
  });

  it("opens the claim drawer when a citation marker is clicked", async () => {
    const wrapper = await mountExpandedResult({
      report: report({
        final_markdown: "# 标题\n\n该文指出方法显著优于基线 [E1]。",
        claim_checks: [
          {
            claim_id: "n2:c1",
            sentence_text: "该文指出方法显著优于基线 [E1]。",
            cited_ref_ids: ["E1"],
            verdict: "overstated",
            confidence: 0.72,
            rationale: "原文只说观察到改善，没有「显著」",
            suggested_fix: "改为「观察到改善」",
            evidence_scope: "abstract_only",
            evidence_passage: "We observed an improvement in accuracy.",
          },
        ],
      }),
    });
    await nextTick();

    const marker = wrapper.get('[data-test="citation-marker"]');
    expect(marker.attributes("data-cite")).toBe("1");
    expect(document.body.querySelector('[data-test="claim-drawer"]')).toBeNull();

    await marker.trigger("click");
    await nextTick();

    const drawer = document.body.querySelector('[data-test="claim-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.textContent).toContain("该文指出方法显著优于基线");
    expect(drawer?.textContent).toContain("原文只说观察到改善");
    expect(drawer?.textContent).toContain("夸大");
    wrapper.unmount();
  });

  it("keeps the claim drawer closed for reports without claim checks", async () => {
    const wrapper = await mountExpandedResult();
    await nextTick();

    await wrapper.get('[data-test="citation-marker"]').trigger("click");
    await nextTick();

    const drawer = document.body.querySelector('[data-test="claim-drawer"]');
    expect(drawer?.textContent).toContain("还没有论断级核验结论");
    wrapper.unmount();
  });

  it("renders the evidence matrix tab, opens claim drawer on cell click, and triggers fill-gap", async () => {
    fillMatrixGap.mockReset().mockResolvedValue({
      task_id: "t-1",
      question_index: 0,
      query: "RAG gap query",
      added_count: 2,
      duplicate_count: 1,
      summary_markdown: "### 补检索",
      evidence_matrix: null,
      bibliography: [],
    });
    const wrapper = mountResult({
      report: report({
        claim_checks: [
          {
            claim_id: "n2:c1",
            sentence_text: "方法显著提升了召回率 [E1]。",
            cited_ref_ids: ["E1"],
            verdict: "supported",
            confidence: 0.9,
            rationale: "原文支持",
            evidence_scope: "full_text",
            evidence_passage: "Recall increased significantly.",
          },
        ],
        evidence_matrix: {
          questions: ["RAG 召回率提升是否稳定？"],
          cells: [
            {
              question_index: 0,
              bucket: "strong",
              claim_ids: ["n2:c1"],
              ref_indices: [1],
              evidence_kind: "excerpt",
              summary: "命中 1 条强支持论断。",
              suggested_query: null,
            },
            {
              question_index: 0,
              bucket: "gap",
              claim_ids: [],
              ref_indices: [],
              evidence_kind: "none",
              summary: "暂无更多空白证据",
              suggested_query: "RAG gap query",
            },
          ],
        },
      }),
    });

    await openMoreMenu(wrapper);
    const matrixTab = wrapper.find('[data-test="result-tab-matrix"]');
    expect(matrixTab.exists()).toBe(true);
    await matrixTab.trigger("click");
    await nextTick();

    await wrapper.find('[data-test="matrix-cell-open-0-strong"]').trigger("click");
    await nextTick();
    const drawer = document.body.querySelector('[data-test="claim-drawer"]');
    expect(drawer?.textContent).toContain("证据矩阵 · Q1 · 强支持");
    expect(drawer?.textContent).toContain("方法显著提升了召回率");

    await wrapper.find('[data-test="matrix-fill-gap-0-gap"]').trigger("click");
    await nextTick();
    await nextTick();
    expect(fillMatrixGap).toHaveBeenCalledWith("task-1", {
      question_index: 0,
      query: "RAG gap query",
    });
    expect(wrapper.emitted("refresh")).toHaveLength(1);
    wrapper.unmount();
  });

  it("支持打开高校标准母版导出弹窗、记忆封面信息并调用 renderTemplate（Phase 1）", async () => {
    localStorage.clear();
    renderTemplateMock.mockResolvedValueOnce(
      new Blob(["docx"], {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );
    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:thesis-mock");
    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);

    const wrapper = mountResult({
      report: report({
        final_markdown: "# 大语言模型综述\n\n## 研究现状\n\n正文字段。",
      }),
    });

    await openMoreMenu(wrapper);
    await wrapper.get('[data-test="export-thesis-template-btn"]').trigger("click");
    await nextTick();

    const dialog = document.body.querySelector('[data-test="thesis-template-dialog"]');
    expect(dialog).not.toBeNull();

    const authorInput = document.body.querySelector(
      '[data-test="thesis-cover-author"]',
    ) as HTMLInputElement;
    authorInput.value = "王小明";
    authorInput.dispatchEvent(new Event("input"));
    await nextTick();

    const confirmBtn = document.body.querySelector(
      '[data-test="thesis-template-confirm"]',
    ) as HTMLButtonElement;
    confirmBtn.click();
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));

    expect(renderTemplateMock).toHaveBeenCalledWith(
      "builtin:literature_review_cn_standard",
      expect.objectContaining({
        sections: expect.objectContaining({
          title: "大语言模型综述",
          author: "王小明",
          body: "# 大语言模型综述\n\n## 研究现状\n\n正文字段。",
        }),
      }),
    );
    expect(JSON.parse(localStorage.getItem("vp:thesis-cover-meta")!)).toMatchObject({
      author: "王小明",
    });

    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
    wrapper.unmount();
  });
});

describe("TaskResult · 开题报告入口（Phase 2）", () => {
  function mountWithRouter(overrides: Record<string, unknown> = {}) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks", name: "tasks", component: { template: "<div />" } },
        {
          path: "/tasks/:taskId",
          name: "task-detail",
          component: { template: "<div />" },
        },
      ],
    });
    const wrapper = mount(TaskResult, {
      props: {
        taskId: "task-42",
        report: report({ final_markdown: "# 大语言模型综述\n\n正文。" }),
        artifacts: [artifact("markdown")],
        ...overrides,
      },
      global: { plugins: [router] },
    });
    return { wrapper, router };
  }

  it("非开题任务展示「生成开题报告」按钮，点击跳转并带上来源任务与选题", async () => {
    const { wrapper, router } = mountWithRouter();

    await openMoreMenu(wrapper);
    const button = wrapper.get('[data-test="create-proposal-btn"]');
    expect(button.text()).toContain("生成开题报告");

    await button.trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/tasks");
    expect(router.currentRoute.value.query.preset).toBe("thesis_proposal");
    expect(router.currentRoute.value.query.sourceTaskId).toBe("task-42");
    expect(router.currentRoute.value.query.topic).toBe("大语言模型综述");
    wrapper.unmount();
  });

  it("开题报告任务不展示生成按钮，导出使用开题报告母版", async () => {
    const { wrapper } = mountWithRouter({ workflowPreset: "thesis_proposal" });

    await openMoreMenu(wrapper);
    expect(wrapper.find('[data-test="create-proposal-btn"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="export-thesis-template-btn"]').text()).toContain(
      "开题报告母版",
    );
    wrapper.unmount();
  });

  it("开题报告导出调用 thesis_proposal 母版并透传参考文献条目", async () => {
    localStorage.clear();
    renderTemplateMock.mockResolvedValueOnce(
      new Blob(["docx"], {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );
    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:proposal-mock");
    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);

    const { wrapper } = mountWithRouter({ workflowPreset: "thesis_proposal" });

    await openMoreMenu(wrapper);
    await wrapper.get('[data-test="export-thesis-template-btn"]').trigger("click");
    await nextTick();

    const confirmBtn = document.body.querySelector(
      '[data-test="thesis-template-confirm"]',
    ) as HTMLButtonElement;
    confirmBtn.click();
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));

    expect(renderTemplateMock).toHaveBeenCalledWith(
      "builtin:thesis_proposal_cn_standard",
      expect.objectContaining({
        bibliography_entries: expect.arrayContaining([
          expect.objectContaining({ index: 1 }),
        ]),
        sections: expect.objectContaining({ title: "大语言模型综述" }),
      }),
    );

    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
    wrapper.unmount();
  });
});

describe("TaskResult · LaTeX 工程包与声明式配图（Issue #106）", () => {
  function mountWithRouter(overrides: Record<string, unknown> = {}) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks", name: "tasks", component: { template: "<div />" } },
        {
          path: "/tasks/:taskId",
          name: "task-detail",
          component: { template: "<div />" },
        },
      ],
    });
    const wrapper = mount(TaskResult, {
      props: {
        taskId: "task-42",
        report: report(),
        artifacts: [artifact("markdown")],
        ...overrides,
      },
      global: { plugins: [router] },
    });
    return { wrapper, router };
  }

  it("打开 LaTeX 模板弹窗、切换模板并在确认后下载 zip", async () => {
    downloadLatexBundle.mockResolvedValueOnce({
      blob: new Blob(["zip"], { type: "application/zip" }),
      filename: "综述-latex-ieee.zip",
    });
    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:latex-mock");
    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    const { wrapper } = mountWithRouter();

    await openMoreMenu(wrapper);
    await wrapper.get('[data-test="export-latex-btn"]').trigger("click");
    await nextTick();

    const dialog = document.body.querySelector('[data-test="latex-template-dialog"]');
    expect(dialog).not.toBeNull();

    const ieeeOption = document.body.querySelector(
      '[data-test="latex-template-ieee"]',
    ) as HTMLButtonElement;
    ieeeOption.click();
    await nextTick();

    const confirmBtn = document.body.querySelector(
      '[data-test="latex-export-confirm"]',
    ) as HTMLButtonElement;
    confirmBtn.click();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(downloadLatexBundle).toHaveBeenCalledWith("task-42", "ieee");
    expect(createObjectUrl).toHaveBeenCalled();

    clickSpy.mockRestore();
    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
    wrapper.unmount();
  });

  it("综述配图面板渲染时间轴/热力图并展示 Mermaid 分类树源码", async () => {
    getSurveyDiagrams.mockResolvedValueOnce({
      task_id: "task-42",
      diagrams: [
        {
          diagram_id: "timeline",
          kind: "timeline",
          title: "研究演进时间轴",
          chart_data: {
            available: true,
            total: 2,
            buckets: [
              { year: 2023, count: 1, items: [{ label: "论文 A", ref_id: "1", year: 2023 }] },
              { year: 2024, count: 1, items: [{ label: "论文 B", ref_id: "2", year: 2024 }] },
            ],
          },
          source_ref_ids: ["1", "2"],
        },
        {
          diagram_id: "evidence-heatmap",
          kind: "evidence_heatmap",
          title: "证据强度热力图",
          chart_data: {
            available: true,
            questions: ["RQ1"],
            buckets: ["strong", "weak_or_caveat", "conflicting", "gap"],
            cells: [{ question_index: 0, bucket: "strong", count: 1 }],
          },
          source_ref_ids: [],
        },
        {
          diagram_id: "taxonomy",
          kind: "taxonomy_mermaid",
          title: "方法分类树",
          mermaid_code: "flowchart LR\n  ROOT --> A",
          chart_data: {},
          source_ref_ids: [],
        },
      ],
    });

    const { wrapper } = mountWithRouter();
    await expandPaperAndRail(wrapper);
    await flushPromises();

    expect(wrapper.get('[data-test="diagram-timeline"]').html()).toContain("<svg");
    expect(wrapper.get('[data-test="diagram-heatmap"]').html()).toContain("<svg");
    expect(wrapper.get('[data-test="diagram-taxonomy"]').text()).toContain("方法分类树");
    wrapper.unmount();
  });

  it("将综述配图与选题构思卡片放入全宽通栏，不挤占 17rem 窄证据栏（方案 A）", async () => {
    const wrapper = await mountExpandedResult();
    const rail = wrapper.get('[data-test="evidence-rail"]');
    const widePanels = wrapper.get('[data-test="result-wide-panels"]');

    expect(rail.classes()).toContain("min-w-0");
    expect(rail.find('[data-test="survey-diagrams"]').exists()).toBe(false);
    expect(rail.find('[data-test="idea-cards-panel"]').exists()).toBe(false);

    expect(widePanels.classes()).toContain("lg:col-span-2");
    expect(widePanels.find('[data-test="survey-diagrams"]').exists()).toBe(true);
    expect(widePanels.find('[data-test="idea-cards-panel"]').exists()).toBe(true);
  });
});

describe("TaskResult · 参考文献沉淀入引用库（Issue #99）", () => {
  function mountWithRouter(overrides: Record<string, unknown> = {}) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks", name: "tasks", component: { template: "<div />" } },
        { path: "/reference-library", name: "reference-library", component: { template: "<div />" } },
      ],
    });
    const wrapper = mount(TaskResult, {
      props: { taskId: "task-1", report: report(), ...overrides },
      global: { plugins: [router] },
    });
    return wrapper;
  }

  it("有参考文献时渲染「存入引用库」按钮，无参考文献时不渲染", async () => {
    const withBib = mountWithRouter();
    await expandPaperAndRail(withBib);
    expect(withBib.find('[data-test="save-bibliography-to-library-btn"]').exists()).toBe(true);
    withBib.unmount();

    const withoutBib = mountWithRouter({ report: report({ bibliography: [] }) });
    await expandPaperAndRail(withoutBib);
    expect(withoutBib.find('[data-test="save-bibliography-to-library-btn"]').exists()).toBe(false);
    withoutBib.unmount();
  });

  it("点击后调用接口并展示统计回执与引用库链接", async () => {
    saveReferencesToLibrary.mockResolvedValue({
      created: 2,
      skipped: 1,
      merged: 1,
      skipped_retracted: 1,
      rejected: [{ ref_id: "r-1", title: "缺年份", reason: "缺少年份" }],
    });
    const wrapper = mountWithRouter();
    await expandPaperAndRail(wrapper);

    await wrapper.get('[data-test="save-bibliography-to-library-btn"]').trigger("click");
    await flushPromises();

    expect(saveReferencesToLibrary).toHaveBeenCalledWith("task-1");
    const feedback = wrapper.get('[data-test="save-bibliography-feedback"]');
    expect(feedback.text()).toContain("已新增 2 条");
    expect(feedback.text()).toContain("跳过已存在 1 条");
    expect(feedback.text()).toContain("合并 1 条");
    expect(feedback.text()).toContain("已过滤撤稿 1 条");
    expect(feedback.text()).toContain("1 条未通过入库校验");
    expect(feedback.find('a[href="/reference-library"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="save-bibliography-to-library-btn"]').text()).toContain(
      "已存入引用库",
    );
    wrapper.unmount();
  });

  it("接口 400 时展示错误提示并恢复按钮可点击", async () => {
    saveReferencesToLibrary.mockRejectedValue(new Error("全部条目都无法入库：缺年份"));
    const wrapper = mountWithRouter();
    await expandPaperAndRail(wrapper);

    const button = wrapper.get('[data-test="save-bibliography-to-library-btn"]');
    await button.trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="save-bibliography-error"]').text()).toContain("全部条目都无法入库");
    expect(wrapper.find('[data-test="save-bibliography-feedback"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="save-bibliography-to-library-btn"]').attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("支持参考文献联动核验抽屉、撤稿定位警示及「送草稿预审」闭环（Wave 2B）", async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/tasks", name: "tasks", component: { template: "<div />" } },
        { path: "/reference-library", name: "reference-library", component: { template: "<div />" } },
        { path: "/review", name: "manuscript-review", component: { template: "<div />" } },
      ],
    });
    const retractedBib: BibliographyEntry = {
      index: 1,
      title: "Retracted Study",
      url: "https://example.com/1",
      verification_status: "verified",
      is_retracted: true,
      retraction_reason: "数据造假",
      quality_flags: ["retracted"],
    };
    const wrapper = mount(TaskResult, {
      props: {
        taskId: "task-1",
        taskTitle: "RAG 综述任务",
        report: report({
          final_markdown: "## 引言\n参考结论 [E1]。",
          bibliography: [retractedBib] as unknown as Record<string, unknown>[],
        }),
      },
      global: { plugins: [router], stubs: { Teleport: true } },
    });
    await expandPaperAndRail(wrapper);
    await flushPromises();

    // 1. 导出区撤稿提示与顶部撤稿定位按钮均可见
    expect(wrapper.find('[data-test="export-retracted-warning"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="retracted-locate-1"]').exists()).toBe(true);

    // 2. 点击参考文献「核验详情」打开抽屉并高亮文献行及正文角标
    await wrapper.get('[data-test="bibliography-verify-1"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="claim-drawer"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="bibliography-item-1"]').classes().join(" ")).toContain("ring-1");
    expect(
      wrapper.get('[data-test="result-markdown"] [data-cite="1"]').attributes("data-cite-active"),
    ).toBe("true");

    // 3. 在正文中定位关闭抽屉
    await wrapper.get('[data-test="claim-locate-paper"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="claim-drawer"]').exists()).toBe(false);

    // 4. 送草稿预审写入 sessionStorage 并跳转 /review
    sessionStorage.removeItem(MANUSCRIPT_REVIEW_PREFILL_KEY);
    try {
      await openMoreMenu(wrapper);
      await wrapper.get('[data-test="send-to-manuscript-review"]').trigger("click");
      await flushPromises();
      const raw = sessionStorage.getItem(MANUSCRIPT_REVIEW_PREFILL_KEY);
      expect(raw).toBeTruthy();
      expect(JSON.parse(raw!)).toMatchObject({
        taskId: "task-1",
        title: "RAG 综述任务",
        markdown: "## 引言\n参考结论 [E1]。",
      });
      expect(router.currentRoute.value.name).toBe("manuscript-review");
    } finally {
      sessionStorage.removeItem(MANUSCRIPT_REVIEW_PREFILL_KEY);
      wrapper.unmount();
    }
  });

  it("Wave 3A：参考文献展示全文/仅摘要深度徽标，禁用导出按钮提供清晰原因提示", async () => {
    const wrapper = mount(TaskResult, {
      props: {
        taskId: "task-1",
        report: report({
          bibliography: [
            { index: 1, title: "Fulltext Ref", url: "https://a.com", verification_status: "verified" },
            { index: 2, title: "Abstract Ref", url: "https://b.com", verification_status: "verified" },
          ] as unknown as Record<string, unknown>[],
          claim_checks: [
            {
              claim_id: "c1",
              sentence_text: "结论 1",
              cited_ref_ids: ["E1"],
              verdict: "supported",
              confidence: 0.9,
              rationale: "全文证据充分支持",
              evidence_scope: "full_text",
            },
            {
              claim_id: "c2",
              sentence_text: "结论 2",
              cited_ref_ids: ["E2"],
              verdict: "unverifiable",
              confidence: 0.5,
              rationale: "仅摘要不足以核验",
              evidence_scope: "abstract_only",
            },
          ],
        }),
        artifacts: [],
      },
      global: { stubs: { Teleport: true } },
    });

    await expandPaperAndRail(wrapper);
    expect(wrapper.get('[data-test="bibliography-scope-1"]').text()).toBe("全文");
    expect(wrapper.get('[data-test="bibliography-scope-2"]').text()).toBe("仅摘要");
    expect(wrapper.get('[data-test="upload-pdf-upgrade-1"]').text()).toBe("替换 PDF");
    expect(wrapper.get('[data-test="upload-pdf-upgrade-2"]').text()).toBe("上传 PDF");
    expect(wrapper.get('[data-test="download-docx"]').attributes("title")).toContain("未生成 DOCX");
    await openMoreMenu(wrapper);
    expect(wrapper.get('[data-test="download-markdown"]').attributes("title")).toContain("未生成 Markdown");
    wrapper.unmount();
  });
});
