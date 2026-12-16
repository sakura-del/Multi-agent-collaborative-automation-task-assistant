import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import {
  VP_MATRIX_CLASSES,
  VpAcademicPaper,
  VpCommandBar,
  VpGlassIsland,
  VpGlassPopover,
  VpListRowCard,
  VpMatrixTable,
  VpMicroButton,
  VpPillTabs,
  VpPrismaFunnel,
  VpRecessedField,
  VpStatusBadge,
  VpWorkspaceSplit,
  type VpMatrixColumn,
  type VpPillTabItem,
  type VpPrismaStep,
} from "@/components/glisse";

const FORBIDDEN_GLASS_MARKERS = [
  "vp-glass-tray",
  "vp-glass-card",
  "backdrop-blur",
] as const;

function assertNoNestedGlassRoot(wrapper: ReturnType<typeof mount>) {
  const rootEl = wrapper.element as HTMLElement;
  const cls = rootEl.getAttribute("class") ?? "";
  for (const marker of FORBIDDEN_GLASS_MARKERS) {
    expect(cls).not.toContain(marker);
  }
  expect(rootEl.hasAttribute("data-vp-glass")).toBe(false);
}

describe("Glisse v2.2 设计系统 12 个核心母组件", () => {
  it("1. VpWorkspaceSplit：比例网格映射、桌面视口高度锁定与完整插槽", () => {
    const wrapper = mount(VpWorkspaceSplit, {
      props: { ratio: "65:35", lockViewport: true },
      slots: {
        command: "<div data-test='slot-cmd'>CMD</div>",
        banner: "<div data-test='slot-banner'>BANNER</div>",
        kpis: "<div>KPI-1</div><div>KPI-2</div>",
        left: "<div data-test='slot-left'>LEFT</div>",
        right: "<div data-test='slot-right'>RIGHT</div>",
      },
    });

    const html = wrapper.html();
    expect(wrapper.classes()).toContain("xl:h-[calc(100vh-156px)]");
    expect(wrapper.classes()).toContain("xl:max-h-[732px]");
    expect(html).toContain("xl:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]");
    expect(wrapper.find("[data-test='slot-cmd']").text()).toBe("CMD");
    expect(wrapper.find("[data-test='slot-banner']").text()).toBe("BANNER");
    expect(wrapper.find("[data-test='slot-left']").text()).toBe("LEFT");
    expect(wrapper.find("[data-test='slot-right']").text()).toBe("RIGHT");
    assertNoNestedGlassRoot(wrapper);

    const unlockedSingle = mount(VpWorkspaceSplit, {
      props: { lockViewport: false, singleColumn: true },
      slots: { default: "<div data-test='slot-single'>SINGLE</div>" },
    });
    expect(unlockedSingle.classes()).not.toContain("xl:h-[calc(100vh-156px)]");
    expect(unlockedSingle.find("[data-test='slot-single']").text()).toBe("SINGLE");
  });

  it("2. VpCommandBar：single / double 双密度模式与全部插槽", () => {
    const single = mount(VpCommandBar, {
      props: { title: "初筛工作台", subtitle: "共 48 篇", density: "single" },
      slots: {
        leading: "<button>返回</button>",
        badge: "<span>v2.2</span>",
        center: "<div data-test='cmd-center'>Tabs</div>",
        actions: "<button data-test='cmd-act'>导出</button>",
        drawer: "<div data-test='cmd-drawer'>筛选条件</div>",
      },
    });

    expect(single.attributes("data-density")).toBe("single");
    expect(single.classes()).toContain("vp-glass-tray");
    expect(single.classes()).toContain("vp-command-hub-surface");
    expect(single.find("h1").text()).toBe("初筛工作台");
    expect(single.find("[data-test='cmd-center']").exists()).toBe(true);
    expect(single.find("[data-test='cmd-act']").exists()).toBe(true);
    expect(single.find("[data-test='cmd-drawer']").exists()).toBe(true);

    const doubleBar = mount(VpCommandBar, {
      props: { title: "抽取矩阵", density: "double" },
      slots: {
        secondary: "<div data-test='cmd-second'>第二行工具带</div>",
      },
    });
    expect(doubleBar.attributes("data-density")).toBe("double");
    expect(doubleBar.classes()).toContain("py-3");
    expect(doubleBar.find("[data-test='cmd-second']").text()).toBe("第二行工具带");
  });

  it("3. VpGlassIsland：flush / default 内边距、独立滚动区与固定底栏", () => {
    const flushIsland = mount(VpGlassIsland, {
      props: {
        as: "aside",
        title: "原文溯源",
        subtitle: "Page 4",
        padding: "flush",
        scrollBody: true,
      },
      slots: {
        "header-leading": "<span>ICON</span>",
        "header-extra": "<button>上一格</button>",
        subheader: "<div data-test='island-sub'>拖放区</div>",
        default: "<div data-test='island-body-content'>正文</div>",
        footer: "<div data-test='island-footer'>快捷键提示</div>",
      },
    });

    expect(flushIsland.element.tagName).toBe("ASIDE");
    expect(flushIsland.classes()).toContain("vp-glass-tray");
    expect(flushIsland.classes()).toContain("vp-command-hub-surface");
    const body = flushIsland.find("[data-vp-island-body='true']");
    expect(body.classes()).toContain("p-0");
    expect(body.classes()).toContain("overflow-y-auto");
    expect(flushIsland.find("[data-test='island-sub']").exists()).toBe(true);
    expect(flushIsland.find("[data-test='island-footer']").text()).toBe("快捷键提示");

    const defaultIsland = mount(VpGlassIsland, {
      props: { padding: "default", scrollBody: false },
      slots: { default: "默认内边距" },
    });
    const defaultBody = defaultIsland.find("[data-vp-island-body='true']");
    expect(defaultBody.classes()).toContain("p-4");
    expect(defaultBody.classes()).toContain("overflow-hidden");
  });

  it("4. VpPillTabs：点击切换、计数渲染、禁用态与键盘左右键导航", async () => {
    const items: VpPillTabItem[] = [
      { value: "all", label: "全部", count: 48, dot: "neutral", testId: "tab-all" },
      { value: "disabled", label: "锁定", disabled: true, testId: "tab-disabled" },
      { value: "included", label: "已纳入", count: 12, dot: "sage", testId: "tab-inc" },
    ];
    const wrapper = mount(VpPillTabs, {
      props: { modelValue: "all", items, ariaLabel: "筛选阶段" },
    });

    assertNoNestedGlassRoot(wrapper);
    const allBtn = wrapper.find("[data-test='tab-all']");
    const disabledBtn = wrapper.find("[data-test='tab-disabled']");
    const incBtn = wrapper.find("[data-test='tab-inc']");

    expect(allBtn.attributes("aria-pressed")).toBe("true");
    expect(allBtn.text()).toContain("48");
    expect(disabledBtn.attributes("disabled")).toBeDefined();

    await disabledBtn.trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    // 键盘右键自动跳过禁用项切到「已纳入」
    await allBtn.trigger("keydown", { key: "ArrowRight" });
    expect(wrapper.emitted("update:modelValue")?.[0]).toEqual(["included"]);

    // 键盘左键跳过禁用项切回「全部」
    await wrapper.setProps({ modelValue: "included" });
    await incBtn.trigger("keydown", { key: "ArrowLeft" });
    expect(wrapper.emitted("update:modelValue")?.[1]).toEqual(["all"]);

    await wrapper.setProps({ modelValue: "all" });
    await incBtn.trigger("click");
    expect(wrapper.emitted("update:modelValue")?.[2]).toEqual(["included"]);
  });

  it("5. VpMicroButton：5 种 variant、loading/disabled 锁止且无荧光霓虹类名", async () => {
    const variants = [
      "surface",
      "ghost",
      "amber",
      "danger-subtle",
      "primary",
    ] as const;

    for (const variant of variants) {
      const btn = mount(VpMicroButton, {
        props: { variant },
        slots: { default: variant },
      });
      assertNoNestedGlassRoot(btn);
      const cls = btn.attributes("class") ?? "";
      expect(cls).not.toContain("vp-cta-btn");
      expect(cls).not.toContain("bg-emerald");
      expect(cls).not.toContain("shadow-emerald");
    }

    const primaryBtn = mount(VpMicroButton, {
      props: { variant: "primary", dot: true },
      slots: { default: "立即开始" },
    });
    expect(primaryBtn.attributes("class")).toContain("--vp-glisse-cta-bg");
    expect(primaryBtn.find("span.bg-amber-500").exists()).toBe(true);

    const loadingBtn = mount(VpMicroButton, {
      props: { loading: true },
      slots: { default: "提交中" },
    });
    expect(loadingBtn.attributes("disabled")).toBeDefined();
    expect(loadingBtn.attributes("aria-busy")).toBe("true");
    await loadingBtn.trigger("click");
    expect(loadingBtn.emitted("click")).toBeUndefined();
  });

  it("6. VpAcademicPaper：单/双栏模式、#1C2534 语义变量绑定与高亮高亮带", () => {
    const paper = mount(VpAcademicPaper, {
      props: {
        eyebrow: "SECTION 3.2 · METHODS",
        title: "Evidence Verification Architecture",
        columns: 2,
        serif: true,
      },
      slots: {
        default: "<p>核心结论：<mark class='vp-glisse-quote-mark'>所有论断均可回溯至原页</mark>。</p>",
        footer: "DOI: 10.1000/veripaper.2026",
      },
    });

    assertNoNestedGlassRoot(paper);
    expect(paper.classes()).toContain("vp-academic-paper");
    expect(paper.classes()).toContain("bg-[var(--vp-glisse-paper-bg)]");
    expect(paper.html()).toContain("md:columns-2");
    expect(paper.find("mark.vp-glisse-quote-mark").text()).toBe("所有论断均可回溯至原页");
    expect(paper.find("footer").text()).toContain("10.1000/veripaper.2026");

    const singleSans = mount(VpAcademicPaper, {
      props: { columns: 1, serif: false },
      slots: { default: "<p>单栏正文</p>" },
    });
    expect(singleSans.html()).not.toContain("md:columns-2");
  });

  it("7. VpMatrixTable：表头单行无截断副标、吸顶首列/表头不含 backdrop-blur", () => {
    const columns: VpMatrixColumn[] = [
      { key: "source", label: "文献来源", tooltip: "第一作者与年份", stickyLeft: true },
      { key: "sample", label: "样本量", align: "right", tooltip: "研究纳入受试者总数" },
    ];
    const table = mount(VpMatrixTable, {
      props: {
        columns,
        stickyHeader: true,
        tableTestId: "matrix-table",
        scrollTestId: "matrix-scroll",
        firstHeaderTestId: "matrix-th-0",
      },
      slots: {
        default: `
          <tr>
            <td class="${VP_MATRIX_CLASSES.stickyCol}">Smith (2025)</td>
            <td class="${VP_MATRIX_CLASSES.cellActive} ${VP_MATRIX_CLASSES.provenanceFull}">N = 412</td>
          </tr>
        `,
      },
    });

    assertNoNestedGlassRoot(table);
    const ths = table.findAll("thead th");
    expect(ths).toHaveLength(2);
    for (const th of ths) {
      expect(th.classes()).toContain("whitespace-nowrap");
      expect(th.classes()).toContain("max-h-[42px]");
      expect(th.classes()).toContain("bg-[var(--vp-glisse-sticky-bg)]");
      expect(th.attributes("class")).not.toContain("backdrop-blur");
      expect(th.findAll("p, br").length).toBe(0);
    }
    expect(ths[0]!.attributes("title")).toBe("第一作者与年份");
    expect(ths[0]!.classes()).toContain("sticky");
    expect(ths[0]!.classes()).toContain("left-0");
    expect(table.find("td.vp-glisse-sticky-col").exists()).toBe(true);
    expect(table.find("td.vp-glisse-cell-active").exists()).toBe(true);
  });

  it("8. VpListRowCard：focused、flashDanger 与水平单行 #actions", () => {
    const row = mount(VpListRowCard, {
      props: { as: "li", focused: true, flashDanger: false },
      slots: {
        title: "<h3>Multi-Agent Citation Verification</h3>",
        badges: "<span>已纳入</span>",
        actions: "<button>纳入</button><button>待定</button><button>排除</button>",
        meta: "<span>2025</span><span>Nature</span>",
        drawer: "<div>排除理由表单</div>",
      },
    });

    assertNoNestedGlassRoot(row);
    expect(row.element.tagName).toBe("LI");
    expect(row.attributes("data-focused")).toBe("true");
    const actionsEl = row.find("[data-vp-row-actions='true']");
    expect(actionsEl.classes()).toContain("flex");
    expect(actionsEl.classes()).toContain("items-center");
    expect(actionsEl.classes()).not.toContain("flex-col");

    const dangerRow = mount(VpListRowCard, {
      props: { flashDanger: true },
      slots: { title: "Rollback" },
    });
    expect(dangerRow.classes()).toContain("ring-destructive/60");
    expect(dangerRow.classes()).toContain("bg-destructive/5");
  });

  it("9. VpStatusBadge：w-fit 与 5 种低饱和 tone", () => {
    const tones = ["neutral", "verified", "amber", "danger", "focus"] as const;
    for (const tone of tones) {
      const badge = mount(VpStatusBadge, {
        props: { tone, dot: true, mono: tone === "focus" },
        slots: { default: `状态-${tone}` },
      });
      assertNoNestedGlassRoot(badge);
      expect(badge.classes()).toContain("w-fit");
      expect(badge.classes()).toContain("tabular-nums");
      expect(badge.attributes("data-tone")).toBe(tone);
      expect(badge.find("span.rounded-full.size-1\\.5").exists()).toBe(true);
    }
  });

  it("10. VpRecessedField：input / textarea / select / switch 四形态双向绑定", async () => {
    const inputField = mount(VpRecessedField, {
      props: { kind: "input", modelValue: "初始", label: "主题", inputTestId: "f-input" },
    });
    assertNoNestedGlassRoot(inputField);
    const inputEl = inputField.find("[data-test='f-input']");
    await inputEl.setValue("新课题");
    expect(inputField.emitted("update:modelValue")?.[0]).toEqual(["新课题"]);

    const textareaField = mount(VpRecessedField, {
      props: { kind: "textarea", modelValue: "摘要", rows: 4, inputTestId: "f-ta" },
    });
    assertNoNestedGlassRoot(textareaField);
    await textareaField.find("[data-test='f-ta']").setValue("更新摘要");
    expect(textareaField.emitted("update:modelValue")?.[0]).toEqual(["更新摘要"]);

    const selectField = mount(VpRecessedField, {
      props: {
        kind: "select",
        modelValue: "gbt",
        options: [
          { value: "gbt", label: "GB/T 7714-2025" },
          { value: "apa", label: "APA 7th" },
        ],
        inputTestId: "f-select",
      },
    });
    assertNoNestedGlassRoot(selectField);
    await selectField.find("[data-test='f-select']").setValue("apa");
    expect(selectField.emitted("update:modelValue")?.[0]).toEqual(["apa"]);

    const switchField = mount(VpRecessedField, {
      props: { kind: "switch", modelValue: false, label: "附带原文摘录", inputTestId: "f-switch" },
    });
    assertNoNestedGlassRoot(switchField);
    const checkbox = switchField.find("[data-test='f-switch']");
    expect(checkbox.classes()).toContain("sr-only");
    await checkbox.setValue(true);
    expect(switchField.emitted("update:modelValue")?.[0]).toEqual([true]);
  });

  it("11. VpPrismaFunnel：horizontal / vertical 双方向 linearGradient 强制声明 userSpaceOnUse", () => {
    const steps: VpPrismaStep[] = [
      { id: "identified", label: "数据库检索识别", count: 240 },
      { id: "screened", label: "标题摘要初筛", count: 120, lossLabel: "-120" },
      { id: "eligible", label: "全文复核", count: 48, lossLabel: "-72" },
      { id: "included", label: "最终纳入综述", count: 26, lossLabel: "-22", isFinal: true },
    ];

    for (const orientation of ["horizontal", "vertical"] as const) {
      const funnel = mount(VpPrismaFunnel, {
        props: { steps, orientation },
      });
      assertNoNestedGlassRoot(funnel);
      const grads = funnel.findAll("linearGradient");
      expect(grads.length).toBeGreaterThanOrEqual(3);
      const ids = new Set<string>();
      for (const grad of grads) {
        expect(grad.attributes("gradientUnits")).toBe("userSpaceOnUse");
        const id = grad.attributes("id");
        expect(id).toBeTruthy();
        if (id) ids.add(id);
      }
      expect(ids.size).toBe(grads.length);
      expect(funnel.find("[data-test='vp-prisma-step-included']").classes()).toContain(
        "vp-prisma-final-card",
      );
    }
  });

  it("12. VpGlassPopover：展开/收起、Esc 关闭与外部点击关闭（无嵌套 backdrop-blur）", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);

    const pop = mount(VpGlassPopover, {
      attachTo: host,
      props: { open: true, panelTestId: "pop-panel", ariaLabel: "更多设置" },
      slots: {
        trigger: "<button data-test='pop-trigger'>更多</button>",
        default: "<div data-test='pop-content'>次要选项</div>",
      },
    });

    assertNoNestedGlassRoot(pop);
    const panel = pop.find("[data-test='pop-panel']");
    expect(panel.exists()).toBe(true);
    expect(panel.attributes("class")).not.toContain("backdrop-blur");

    // 内部点击不关闭
    await pop.find("[data-test='pop-content']").trigger("pointerdown");
    expect(pop.emitted("update:open")).toBeUndefined();

    // Esc 关闭
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(pop.emitted("update:open")?.[0]).toEqual([false]);

    // 外部点击关闭
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(pop.emitted("update:open")?.[1]).toEqual([false]);

    pop.unmount();
    host.remove();
  });
});
