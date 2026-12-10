import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { routerKey } from "vue-router";

import {
  clearLibrary,
  deleteLibraryItem,
  getLibrarySummary,
  listLibraryItems,
  updateLibraryItem,
} from "@/api/reference-library";
import * as toastLib from "@/lib/toast";
import type { LibraryItemOut } from "@/api/types";
import ReferenceLibraryView from "@/views/ReferenceLibraryView.vue";

vi.mock("@/api/reference-library", () => ({
  listLibraryItems: vi.fn(),
  getLibrarySummary: vi.fn(),
  deleteLibraryItem: vi.fn(),
  clearLibrary: vi.fn(),
  updateLibraryItem: vi.fn(),
}));

// 引用库页（2026-10-26 引用库计划 §3.6）。
//
// 这一页存在的理由：导入页此前解析完什么也做不了。现在链路是
// 导入 → 保存 → 本页可查可删 → 创建任务时选「我的引用库」。

function libraryItem(overrides: Partial<LibraryItemOut> = {}): LibraryItemOut {
  return {
    item_id: "item-1",
    ref_id: "doi:10.1234/a",
    title: "检索增强生成评估方法综述",
    authors: ["牛耕田", "李四"],
    year: 2024,
    container_title: "计算机学报",
    doi: "10.1234/a",
    type: "article-journal",
    ...overrides,
  };
}

async function mountView(routerPush?: ReturnType<typeof vi.fn>) {
  const wrapper = mount(ReferenceLibraryView, {
    global: routerPush
      ? { provide: { [routerKey as symbol]: { push: routerPush } } }
      : undefined,
  });
  await flushPromises();
  return wrapper;
}

describe("ReferenceLibraryView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listLibraryItems).mockResolvedValue({
      items: [libraryItem(), libraryItem({ item_id: "item-2", ref_id: "doi:10.1/b", title: "第二篇" })],
      total: 2,
    });
    vi.mocked(getLibrarySummary).mockResolvedValue({ total: 2, usable_as_source: 2 });
  });

  it("列出条目并展示关键字段", async () => {
    const wrapper = await mountView();

    const row = wrapper.find('[data-test="library-row-item-1"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain("检索增强生成评估方法综述");
    expect(row.text()).toContain("牛耕田");
    expect(row.text()).toContain("2024");
    expect(row.text()).toContain("10.1234/a");
  });

  it("展示摘要（总条数 + 可作文献源条数）", async () => {
    const wrapper = await mountView();

    const summary = wrapper.find('[data-test="library-summary"]');
    expect(summary.exists()).toBe(true);
    expect(summary.text()).toContain("2");
  });

  it("空态给出明确引导（指向导入页）", async () => {
    vi.mocked(listLibraryItems).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(getLibrarySummary).mockResolvedValue({ total: 0, usable_as_source: 0 });

    const wrapper = await mountView();

    const empty = wrapper.find('[data-test="library-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toMatch(/导入/);
  });

  it("空库时摘要仍然显示（0 条是有效信息，不能藏起来）", async () => {
    // 真实浏览器验证抓到的缺陷：原先 `v-if="summary.total > 0"` 把摘要卡
    // 和清空按钮一起藏了，空库时页面只剩一句「还是空的」，看不到计数。
    vi.mocked(listLibraryItems).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(getLibrarySummary).mockResolvedValue({ total: 0, usable_as_source: 0 });

    const wrapper = await mountView();

    const summary = wrapper.find('[data-test="library-summary"]');
    expect(summary.exists()).toBe(true);
    expect(summary.text()).toContain("0");
  });

  it("空库时不显示清空按钮（没什么可清）", async () => {
    vi.mocked(listLibraryItems).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(getLibrarySummary).mockResolvedValue({ total: 0, usable_as_source: 0 });

    const wrapper = await mountView();

    expect(wrapper.find('[data-test="library-clear"]').exists()).toBe(false);
  });

  it("页面说明要讲清「能怎么用」（创建任务时选它）", async () => {
    const wrapper = await mountView();

    const hint = wrapper.find('[data-test="library-hint"]');
    expect(hint.exists()).toBe(true);
    expect(hint.text()).toMatch(/创建任务/);
  });

  it("单条删除改 5 秒撤回：立即隐藏，5 秒内点撤回原位恢复且不发请求（Wave 3B）", async () => {
    vi.useFakeTimers();
    try {
      const toastSpy = vi.spyOn(toastLib, "toastInfo");
      vi.mocked(deleteLibraryItem).mockResolvedValue(undefined);

      const wrapper = await mountView();
      await wrapper.find('[data-test="library-delete-item-1"]').trigger("click");

      // 立即乐观移除且无 ConfirmBar 确认条
      expect(wrapper.find('[data-test="library-row-item-1"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="library-delete-confirm-item-1"]').exists()).toBe(false);
      expect(deleteLibraryItem).not.toHaveBeenCalled();

      // 5 秒内点撤回恢复，且到期后也不再发删除请求
      const undoAction = toastSpy.mock.calls.at(-1)?.[1]?.action as
        | { label: string; onClick: () => void }
        | undefined;
      expect(undoAction?.label).toBe("撤回");
      undoAction?.onClick();
      await flushPromises();
      expect(wrapper.find('[data-test="library-row-item-1"]').exists()).toBe(true);
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(deleteLibraryItem).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("单条删除满 5 秒后真实调用删除接口（Wave 3B）", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(deleteLibraryItem).mockResolvedValue(undefined);

      const wrapper = await mountView();
      await wrapper.find('[data-test="library-delete-item-1"]').trigger("click");
      expect(deleteLibraryItem).not.toHaveBeenCalled();

      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(deleteLibraryItem).toHaveBeenCalledWith("item-1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("清空也要二次确认", async () => {
    vi.mocked(clearLibrary).mockResolvedValue({ deleted: 2 });

    const wrapper = await mountView();
    await wrapper.find('[data-test="library-clear"]').trigger("click");
    await flushPromises();

    expect(clearLibrary).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="library-clear-confirm"]').exists()).toBe(true);
  });

  it("确认清空后调用接口", async () => {
    vi.mocked(clearLibrary).mockResolvedValue({ deleted: 2 });

    const wrapper = await mountView();
    await wrapper.find('[data-test="library-clear"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-clear-confirm"]').trigger("click");
    await flushPromises();

    expect(clearLibrary).toHaveBeenCalledTimes(1);
  });

  it("可以取消清空引用库", async () => {
    const wrapper = await mountView();
    await wrapper.find('[data-test="library-clear"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="library-clear-confirm"]').exists()).toBe(true);

    await wrapper.find('[data-test="library-clear-cancel"]').trigger("click");
    await flushPromises();

    expect(clearLibrary).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="library-clear-confirm"]').exists()).toBe(false);
  });

  it("列表加载失败时展示错误横幅", async () => {
    vi.mocked(listLibraryItems).mockRejectedValue(new Error("网络错误"));

    const wrapper = await mountView();

    expect(wrapper.find('[data-test="library-load-error"]').text()).toContain("网络错误");
  });

  it("摘要失败不连坐列表（局部失败不连坐）", async () => {
    // AGENTS §5 #23：Promise.all 会让一个接口失败吞掉另一个的结果
    vi.mocked(getLibrarySummary).mockRejectedValue(new Error("summary 500"));

    const wrapper = await mountView();

    expect(wrapper.find('[data-test="library-row-item-1"]').exists()).toBe(true);
  });

  it("加载中不显示空态（避免把加载误报成没有条目）", async () => {
    let resolveList: (value: unknown) => void = () => {};
    vi.mocked(listLibraryItems).mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }) as never
    );

    const wrapper = mount(ReferenceLibraryView);
    await flushPromises();

    expect(wrapper.find('[data-test="library-empty"]').exists()).toBe(false);

    resolveList({ items: [libraryItem()], total: 1 });
    await flushPromises();
    expect(wrapper.find('[data-test="library-row-item-1"]').exists()).toBe(true);
  });
});

/**
 * 条目编辑（2026-10-26 引用库遗留计划 §3.5）。
 *
 * 真实需求是「改个错字」和「补一个漏掉的年份」，不是完整书目编辑器。
 * 关键约束：**只发用户真正改了的字段** —— 发全量会把没动的字段覆盖成 null。
 */
describe("ReferenceLibraryView 编辑条目", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listLibraryItems).mockResolvedValue({
      items: [libraryItem()],
      total: 1,
    });
    vi.mocked(getLibrarySummary).mockResolvedValue({ total: 1, usable_as_source: 1 });
    vi.mocked(updateLibraryItem).mockResolvedValue(libraryItem());
  });

  it("点编辑展开表单并预填当前值", async () => {
    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();

    const form = wrapper.find('[data-test="library-edit-form-item-1"]');
    expect(form.exists()).toBe(true);
    expect(
      (wrapper.find('[data-test="library-edit-title-item-1"]').element as HTMLInputElement).value
    ).toBe("检索增强生成评估方法综述");
    expect(
      (wrapper.find('[data-test="library-edit-year-item-1"]').element as HTMLInputElement).value
    ).toBe("2024");
  });

  it("只发改过的字段（不覆盖未修改的字段）", async () => {
    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-edit-title-item-1"]').setValue("改过的题名");
    await wrapper.find('[data-test="library-edit-save-item-1"]').trigger("click");
    await flushPromises();

    expect(updateLibraryItem).toHaveBeenCalledWith("item-1", { title: "改过的题名" });
  });

  it("没改任何字段时不发请求", async () => {
    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-edit-save-item-1"]').trigger("click");
    await flushPromises();

    expect(updateLibraryItem).not.toHaveBeenCalled();
  });

  it("改年份时发 issued_year（不是 year）", async () => {
    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-edit-year-item-1"]').setValue("2023");
    await wrapper.find('[data-test="library-edit-save-item-1"]').trigger("click");
    await flushPromises();

    expect(updateLibraryItem).toHaveBeenCalledWith("item-1", { issued_year: 2023 });
  });

  it("年份留空时发 null（后端会拒绝并给出原因）", async () => {
    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-edit-year-item-1"]').setValue("");
    await wrapper.find('[data-test="library-edit-save-item-1"]').trigger("click");
    await flushPromises();

    expect(updateLibraryItem).toHaveBeenCalledWith("item-1", { issued_year: null });
  });

  it("年份非法时本地拦截，不发请求", async () => {
    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-edit-year-item-1"]').setValue("abc");
    await wrapper.find('[data-test="library-edit-save-item-1"]').trigger("click");
    await flushPromises();

    expect(updateLibraryItem).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="library-action-error"]').text()).toMatch(/年份/);
  });

  it("后端拒绝时如实展示原因（准入检查在服务端）", async () => {
    vi.mocked(updateLibraryItem).mockRejectedValue(
      new Error("修改后不符合入库条件：缺出版年份：无法确定发表时间，不能作为文献源使用")
    );

    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-edit-year-item-1"]').setValue("");
    await wrapper.find('[data-test="library-edit-save-item-1"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="library-action-error"]').text()).toMatch(/缺出版年份/);
  });

  it("可以取消编辑", async () => {
    const wrapper = await mountView();

    await wrapper.find('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="library-edit-cancel-item-1"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="library-edit-form-item-1"]').exists()).toBe(false);
    expect(updateLibraryItem).not.toHaveBeenCalled();
  });

  it("支持按关键词与年份筛选并可在无结果时一键清除（Issue #56）", async () => {
    const wrapper = await mountView();
    vi.mocked(listLibraryItems).mockResolvedValueOnce({ items: [], total: 0 });

    await wrapper.get('[data-test="library-search"]').setValue("Patrick Lewis");
    await wrapper.get('[data-test="library-year-filter"]').setValue("2020");
    await wrapper.get('[data-test="library-filter-bar"]').trigger("submit");
    await flushPromises();

    expect(listLibraryItems).toHaveBeenLastCalledWith({
      limit: 20,
      offset: 0,
      q: "Patrick Lewis",
      year: 2020,
    });
    expect(wrapper.find('[data-test="library-filtered-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="library-empty"]').exists()).toBe(false);

    vi.mocked(listLibraryItems).mockResolvedValueOnce({
      items: [libraryItem()],
      total: 1,
    });
    await wrapper.get('[data-test="library-filtered-empty-reset"]').trigger("click");
    await flushPromises();

    expect(listLibraryItems).toHaveBeenLastCalledWith({ limit: 20, offset: 0 });
  });

  it("单条删除 5 秒提交失败时原位恢复条目并展示错误（Wave 3B）", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(deleteLibraryItem).mockRejectedValueOnce(new Error("删除条目失败"));

      const wrapper = await mountView();
      await wrapper.get('[data-test="library-delete-item-1"]').trigger("click");
      expect(wrapper.find('[data-test="library-row-item-1"]').exists()).toBe(false);

      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(wrapper.find('[data-test="library-action-error"]').text()).toContain("删除条目失败");
      expect(wrapper.find('[data-test="library-row-item-1"]').exists()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("就地编辑保存直接用返回值更新列表项，不再整页重刷（Wave 3B）", async () => {
    vi.mocked(updateLibraryItem).mockResolvedValueOnce(
      libraryItem({ item_id: "item-1", title: "原地更新标题" }),
    );
    const wrapper = await mountView();
    const listCallsBefore = vi.mocked(listLibraryItems).mock.calls.length;

    await wrapper.get('[data-test="library-edit-item-1"]').trigger("click");
    await wrapper.get('[data-test="library-edit-title-item-1"]').setValue("原地更新标题");
    await wrapper.get('[data-test="library-edit-save-item-1"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="library-row-item-1"]').text()).toContain("原地更新标题");
    expect(vi.mocked(listLibraryItems).mock.calls.length).toBe(listCallsBefore);
  });

  it("搜索支持 300ms 自动防抖、清空立即复位及手动提交去重", async () => {
    vi.useFakeTimers();
    try {
      const wrapper = await mountView();
      vi.mocked(listLibraryItems).mockClear();

      // 输入变化在 300ms 内不发请求，满 300ms 自动触发一次
      await wrapper.get('[data-test="library-search"]').setValue("RAG");
      vi.advanceTimersByTime(200);
      await flushPromises();
      expect(listLibraryItems).not.toHaveBeenCalled();

      vi.advanceTimersByTime(100);
      await flushPromises();
      expect(listLibraryItems).toHaveBeenCalledTimes(1);
      expect(listLibraryItems).toHaveBeenLastCalledWith({
        limit: 20,
        offset: 0,
        q: "RAG",
      });

      // 手动提交取消挂起的防抖定时器，不发两次重复请求
      vi.mocked(listLibraryItems).mockClear();
      await wrapper.get('[data-test="library-search"]').setValue("LLM");
      await wrapper.get('[data-test="library-filter-bar"]').trigger("submit");
      await flushPromises();
      vi.advanceTimersByTime(400);
      await flushPromises();
      expect(listLibraryItems).toHaveBeenCalledTimes(1);
      expect(listLibraryItems).toHaveBeenLastCalledWith({
        limit: 20,
        offset: 0,
        q: "LLM",
      });

      // 清空输入立即触发重置查询
      vi.mocked(listLibraryItems).mockClear();
      await wrapper.get('[data-test="library-search"]').setValue("");
      await flushPromises();
      expect(listLibraryItems).toHaveBeenCalledTimes(1);
      expect(listLibraryItems).toHaveBeenLastCalledWith({
        limit: 20,
        offset: 0,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("请求竞态保护：慢请求晚于快请求返回时丢弃过期结果", async () => {
    const wrapper = await mountView();

    let resolveSlow!: (v: { items: LibraryItemOut[]; total: number }) => void;
    let resolveFast!: (v: { items: LibraryItemOut[]; total: number }) => void;

    vi.mocked(listLibraryItems)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlow = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFast = resolve;
          }),
      );

    await wrapper.get('[data-test="library-search"]').setValue("slow");
    await wrapper.get('[data-test="library-filter-bar"]').trigger("submit");

    await wrapper.get('[data-test="library-search"]').setValue("fast");
    await wrapper.get('[data-test="library-filter-bar"]').trigger("submit");

    // 快请求先返回最新数据
    resolveFast({
      items: [libraryItem({ item_id: "fast-1", title: "最新快响应结果" })],
      total: 1,
    });
    await flushPromises();
    expect(wrapper.text()).toContain("最新快响应结果");

    // 慢请求随后才返回，必须被丢弃
    resolveSlow({
      items: [libraryItem({ item_id: "slow-1", title: "过期慢响应结果" })],
      total: 1,
    });
    await flushPromises();
    expect(wrapper.text()).toContain("最新快响应结果");
    expect(wrapper.text()).not.toContain("过期慢响应结果");
  });

  it("顶部提供「导入题录」与「以引用库建任务」快捷闭环入口（Wave 2A）", async () => {
    const pushMock = vi.fn();
    const wrapper = await mountView(pushMock);

    await wrapper.get('[data-test="library-goto-import"]').trigger("click");
    expect(pushMock).toHaveBeenCalledWith("/references/import");

    await wrapper.get('[data-test="library-create-task"]').trigger("click");
    expect(pushMock).toHaveBeenCalledWith({
      name: "tasks",
      query: { action: "create", source: "library" },
    });
  });

  it("无可用条目时不显示「以引用库建任务」按钮（Wave 2A）", async () => {
    vi.mocked(listLibraryItems).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(getLibrarySummary).mockResolvedValue({ total: 0, usable_as_source: 0 });

    const wrapper = await mountView(vi.fn());
    expect(wrapper.find('[data-test="library-create-task"]').exists()).toBe(false);
  });

  it("非法年份展示行内提示，行内编辑支持就近报错、Enter 保存与 Esc 取消（Wave 4）", async () => {
    const wrapper = await mountView();

    await wrapper.get('[data-test="library-year-filter"]').setValue("20");
    await flushPromises();
    expect(wrapper.find('[data-test="library-year-invalid"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="library-year-filter"]').attributes("aria-invalid")).toBe("true");

    await wrapper.get('[data-test="library-edit-item-1"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="library-edit-year-item-1"]').setValue("abc");
    await wrapper.get('[data-test="library-edit-form-item-1"]').trigger("submit");
    await flushPromises();
    expect(wrapper.get('[data-test="library-edit-error-item-1"]').text()).toMatch(/年份/);

    await wrapper.get('[data-test="library-edit-form-item-1"]').trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find('[data-test="library-edit-form-item-1"]').exists()).toBe(false);
  });
});
