import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import AnnotationPanel from "@/components/collaboration/AnnotationPanel.vue";

vi.mock("@/api/collaboration", () => ({
  listAnnotations: vi.fn(),
  createAnnotation: vi.fn(),
  resolveAnnotation: vi.fn(),
  reopenAnnotation: vi.fn(),
  deleteAnnotation: vi.fn(),
  updateAnnotation: vi.fn(),
}));

import * as toastLib from "@/lib/toast";
import {
  createAnnotation,
  deleteAnnotation,
  listAnnotations,
  reopenAnnotation,
  resolveAnnotation,
  updateAnnotation,
} from "@/api/collaboration";

function annotation(overrides: Record<string, unknown> = {}) {
  return {
    annotation_id: "a1",
    task_id: "t1",
    author_id: "u1",
    author_name: "导师",
    anchor_type: "task",
    anchor_key: null,
    content: "请补充局限性讨论",
    resolved_at: null,
    created_at: "2026-10-21T10:00:00Z",
    ...overrides,
  };
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(AnnotationPanel, {
    props: { taskId: "t1", currentUserId: "u1", ...props },
  });
}

beforeEach(() => {
  vi.mocked(listAnnotations).mockReset();
  vi.mocked(createAnnotation).mockReset();
  vi.mocked(resolveAnnotation).mockReset();
  vi.mocked(reopenAnnotation).mockReset();
  vi.mocked(deleteAnnotation).mockReset();
  vi.mocked(updateAnnotation).mockReset();
});

describe("AnnotationPanel", () => {
  it("展示批注列表与待处理计数", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([
      annotation(),
      annotation({ annotation_id: "a2", content: "第二条", author_id: "u2" }),
    ] as never);

    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-test="annotation-list"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("请补充局限性讨论");
    expect(wrapper.text()).toContain("2 条待处理");
  });

  it("空态给出「导师可写批注」的引导", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([] as never);

    const wrapper = mountPanel();
    await flushPromises();

    const empty = wrapper.find('[data-test="annotation-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain("批注");
  });

  it("加载失败显示错误而非空态", async () => {
    vi.mocked(listAnnotations).mockRejectedValue(new Error("后端 500"));

    const wrapper = mountPanel();
    await flushPromises();

    expect(wrapper.find('[data-test="annotation-error"]').text()).toContain("后端 500");
    expect(wrapper.find('[data-test="annotation-empty"]').exists()).toBe(false);
  });

  it("提交批注后追加到列表并清空输入", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([] as never);
    vi.mocked(createAnnotation).mockResolvedValue(
      annotation({ annotation_id: "new1", content: "新批注" }) as never
    );

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-test="annotation-input"]').setValue("新批注");
    await wrapper.get('[data-test="annotation-form"]').trigger("submit");
    await flushPromises();

    // 任务级批注：anchor_type=task（段落批注走任务详情页的段落入口）
    expect(createAnnotation).toHaveBeenCalledWith("t1", {
      anchor_type: "task",
      content: "新批注",
    });
    expect(wrapper.find('[data-test="annotation-row-new1"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="annotation-input"]').element as HTMLTextAreaElement).value).toBe(
      ""
    );
  });

  it("空白内容不提交", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([] as never);

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-test="annotation-input"]').setValue("   ");
    await wrapper.get('[data-test="annotation-form"]').trigger("submit");
    await flushPromises();

    expect(createAnnotation).not.toHaveBeenCalled();
  });

  it("标记已解决后显示「已解决」徽标且仍在列表里", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([annotation()] as never);
    vi.mocked(resolveAnnotation).mockResolvedValue(
      annotation({ resolved_at: "2026-10-21T12:00:00Z" }) as never
    );

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-test="annotation-resolve-a1"]').trigger("click");
    await flushPromises();

    // 已解决不删除（导师要能看到历史意见）
    expect(wrapper.find('[data-test="annotation-row-a1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="annotation-resolved-a1"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("全部已处理");
  });

  it("已解决的批注可重新打开", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([
      annotation({ resolved_at: "2026-10-21T12:00:00Z" }),
    ] as never);
    vi.mocked(reopenAnnotation).mockResolvedValue(annotation() as never);

    const wrapper = mountPanel();
    await flushPromises();

    await wrapper.get('[data-test="annotation-reopen-a1"]').trigger("click");
    await flushPromises();

    expect(reopenAnnotation).toHaveBeenCalledWith("t1", "a1");
    expect(wrapper.find('[data-test="annotation-resolved-a1"]').exists()).toBe(false);
  });

  it("只有作者本人能看到删除按钮", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([
      annotation({ annotation_id: "mine", author_id: "u1" }),
      annotation({ annotation_id: "others", author_id: "u2" }),
    ] as never);

    const wrapper = mountPanel({ currentUserId: "u1" });
    await flushPromises();

    expect(wrapper.find('[data-test="annotation-delete-mine"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="annotation-delete-others"]').exists()).toBe(false);
  });

  it("删除改为 5 秒可撤回：立即乐观移除，撤回恢复且不发请求，满 5 秒真正删除（Wave 3B）", async () => {
    vi.useFakeTimers();
    try {
      const toastSpy = vi.spyOn(toastLib, "toastInfo");
      vi.mocked(listAnnotations).mockResolvedValue([annotation()] as never);
      vi.mocked(deleteAnnotation).mockResolvedValue(undefined as never);

      const wrapper = mountPanel();
      await flushPromises();

      // 点击删除立即乐观移除，5 秒内未发 DELETE 请求
      await wrapper.get('[data-test="annotation-delete-a1"]').trigger("click");
      expect(wrapper.find('[data-test="annotation-row-a1"]').exists()).toBe(false);
      expect(deleteAnnotation).not.toHaveBeenCalled();

      // 5 秒内点 Toast「撤回」恢复原位且不发请求
      const undoAction = toastSpy.mock.calls.at(-1)?.[1]?.action as
        | { label: string; onClick: () => void }
        | undefined;
      expect(undoAction?.label).toBe("撤回");
      undoAction?.onClick();
      await flushPromises();
      expect(wrapper.find('[data-test="annotation-row-a1"]').exists()).toBe(true);
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(deleteAnnotation).not.toHaveBeenCalled();

      // 再次删除并等待 5 秒到期，真正发送 deleteAnnotation
      await wrapper.get('[data-test="annotation-delete-a1"]').trigger("click");
      expect(wrapper.find('[data-test="annotation-row-a1"]').exists()).toBe(false);
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(deleteAnnotation).toHaveBeenCalledWith("t1", "a1");
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("并发乐观切换多条批注已解决状态，失败精准回滚并闪烁提醒（Wave 3B）", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: (v: unknown) => void;
      let rejectSecond!: (e: Error) => void;
      vi.mocked(listAnnotations).mockResolvedValue([
        annotation({ annotation_id: "a1", resolved_at: null }),
        annotation({ annotation_id: "a2", resolved_at: null, content: "第二条" }),
      ] as never);
      vi.mocked(resolveAnnotation)
        .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }) as never)
        .mockImplementationOnce(() => new Promise((_, rej) => { rejectSecond = rej; }) as never);

      const wrapper = mountPanel();
      await flushPromises();

      await wrapper.get('[data-test="annotation-resolve-a1"]').trigger("click");
      await wrapper.get('[data-test="annotation-resolve-a2"]').trigger("click");
      // 0ms 即见两条都乐观切换为已解决
      expect(wrapper.find('[data-test="annotation-resolved-a1"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="annotation-resolved-a2"]').exists()).toBe(true);
      expect(wrapper.text()).toContain("全部已处理");

      // a2 失败回滚，a1 不受影响
      rejectSecond(new Error("权限不足"));
      await flushPromises();
      expect(wrapper.find('[data-test="annotation-resolved-a2"]').exists()).toBe(false);
      expect(wrapper.find('[data-test="annotation-row-a2"]').classes()).toContain("ring-destructive/60");
      expect(wrapper.find('[data-test="annotation-resolved-a1"]').exists()).toBe(true);
      expect(wrapper.text()).toContain("1 条待处理");

      resolveFirst(annotation({ annotation_id: "a1", resolved_at: "2026-12-10T00:00:00Z" }));
      await flushPromises();
      expect(wrapper.find('[data-test="annotation-resolved-a1"]').exists()).toBe(true);
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("支持 Ctrl+Enter 快捷提交批注", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([] as never);
    vi.mocked(createAnnotation).mockResolvedValue(
      annotation({ annotation_id: "new2", content: "快捷键批注" }) as never
    );

    const wrapper = mountPanel();
    await flushPromises();

    const textarea = wrapper.get('[data-test="annotation-input"]');
    await textarea.setValue("快捷键批注");
    await textarea.trigger("keydown.ctrl.enter");
    await flushPromises();

    expect(createAnnotation).toHaveBeenCalledWith("t1", {
      anchor_type: "task",
      content: "快捷键批注",
    });
  });

  it("段落批注显示「段落」徽标、锚点定位按钮，支持筛选待处理与作者行内编辑（Wave 4）", async () => {
    vi.mocked(listAnnotations).mockResolvedValue([
      annotation({
        annotation_id: "a1",
        author_id: "u1",
        anchor_type: "paragraph",
        anchor_key: "abcdef1234567890",
        content: "原文段落批注",
      }),
      annotation({
        annotation_id: "a2",
        author_id: "u2",
        resolved_at: "2026-10-21T12:00:00Z",
        content: "已处理意见",
      }),
    ] as never);
    vi.mocked(updateAnnotation).mockResolvedValue(
      annotation({
        annotation_id: "a1",
        author_id: "u1",
        anchor_type: "paragraph",
        anchor_key: "abcdef1234567890",
        content: "已修订的段落批注",
      }) as never,
    );

    const wrapper = mountPanel({ currentUserId: "u1" });
    await flushPromises();

    // 段落锚点与定位事件
    const row = wrapper.get('[data-test="annotation-row-a1"]');
    expect(row.text()).toContain("段落");
    expect(row.text()).toContain("abcdef12");
    await wrapper.get('[data-test="annotation-locate-a1"]').trigger("click");
    expect(wrapper.emitted("locateAnchor")).toHaveLength(1);

    // 筛选待处理：隐藏已解决的 a2
    await wrapper.get('[data-test="annotation-filter-unresolved"]').trigger("click");
    expect(wrapper.find('[data-test="annotation-row-a1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="annotation-row-a2"]').exists()).toBe(false);

    // 作者本人可编辑（他人 a2 切回全部后也无编辑按钮）
    await wrapper.get('[data-test="annotation-filter-all"]').trigger("click");
    expect(wrapper.find('[data-test="annotation-edit-a2"]').exists()).toBe(false);
    await wrapper.get('[data-test="annotation-edit-a1"]').trigger("click");
    await wrapper.get('[data-test="annotation-edit-input-a1"]').setValue("已修订的段落批注");
    await wrapper.get('[data-test="annotation-edit-save-a1"]').trigger("click");
    await flushPromises();

    expect(updateAnnotation).toHaveBeenCalledWith("t1", "a1", "已修订的段落批注");
    expect(wrapper.get('[data-test="annotation-row-a1"]').text()).toContain("已修订的段落批注");
  });
});
