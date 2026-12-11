import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import TaskShareButton from "@/components/tasks/TaskShareButton.vue";
import {
  createTaskShareLink,
  getTaskShareMeta,
  revokeTaskShareLinks,
} from "@/api/share";

vi.mock("@/api/share", () => ({
  createTaskShareLink: vi.fn(),
  getTaskShareMeta: vi.fn(),
  revokeTaskShareLinks: vi.fn(),
}));

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  toastSuccess,
  toastError,
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
}));

const clipboardWrite = vi.fn(async () => undefined);

function mountButton() {
  return mount(TaskShareButton, {
    props: { taskId: "task-1" },
    global: { stubs: { Teleport: true } },
  });
}

describe("TaskShareButton（只读分享入口 · Issue #172）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWrite },
      configurable: true,
    });
    vi.mocked(getTaskShareMeta).mockResolvedValue({ exists: false });
    vi.mocked(createTaskShareLink).mockResolvedValue({
      token: "good-token",
      share_path: "/share/good-token",
      expires_at: "2027-01-01T00:00:00Z",
    });
    vi.mocked(revokeTaskShareLinks).mockResolvedValue({} as never);
  });

  it("打开对话框时拉取元信息；无活跃链接时生成并展示一次性明文链接", async () => {
    const wrapper = mountButton();
    await wrapper.get('[data-test="task-share-button"]').trigger("click");
    await flushPromises();

    expect(getTaskShareMeta).toHaveBeenCalledWith("task-1");
    expect(wrapper.find('[data-test="share-created-panel"]').exists()).toBe(false);

    await wrapper.get('[data-test="share-create"]').trigger("click");
    await flushPromises();

    expect(createTaskShareLink).toHaveBeenCalledWith("task-1", 30);
    const input = wrapper.get('[data-test="share-link-input"]').element as HTMLInputElement;
    expect(input.value).toContain("/share/good-token");

    await wrapper.get('[data-test="share-copy"]').trigger("click");
    await flushPromises();
    expect(clipboardWrite).toHaveBeenCalledWith(input.value);
    expect(toastSuccess).toHaveBeenCalledWith("分享链接已复制");
  });

  it("已有活跃链接时只看元信息，支持轮换与撤销", async () => {
    vi.mocked(getTaskShareMeta).mockResolvedValue({
      exists: true,
      created_at: "2026-12-01T01:02:03Z",
      expires_at: "2027-01-01T00:00:00Z",
      view_count: 7,
    });
    const wrapper = mountButton();
    await wrapper.get('[data-test="task-share-button"]').trigger("click");
    await flushPromises();

    const panel = wrapper.get('[data-test="share-existing-panel"]').text();
    expect(panel).toContain("已被浏览 7 次");
    expect(wrapper.get('[data-test="share-create"]').text()).toContain("重新生成（轮换）");
    expect(wrapper.find('[data-test="share-link-input"]').exists()).toBe(false);

    vi.mocked(getTaskShareMeta).mockResolvedValue({ exists: false });
    await wrapper.get('[data-test="share-revoke"]').trigger("click");
    await flushPromises();
    expect(revokeTaskShareLinks).toHaveBeenCalledWith("task-1");

    await wrapper.get('[data-test="share-create"]').trigger("click");
    await flushPromises();
    expect(createTaskShareLink).toHaveBeenCalledWith("task-1", 30);
    expect(wrapper.find('[data-test="share-created-panel"]').exists()).toBe(true);
  });
});
