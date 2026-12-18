import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import ModelSettingsView from "@/views/ModelSettingsView.vue";

vi.mock("@/api/llm-credentials", () => ({
    listLLMCredentials: vi.fn(),
    listLLMProviders: vi.fn(),
    createLLMCredential: vi.fn(),
    updateLLMCredential: vi.fn(),
    deleteLLMCredential: vi.fn(),
    probeLLMCredential: vi.fn(),
    testLLMCredential: vi.fn(),
}));

vi.mock("@/api/data-source-credentials", () => ({
    listDataSourceCredentials: vi.fn(),
    saveDataSourceCredential: vi.fn(),
    deleteDataSourceCredential: vi.fn(),
}));

const { listNodeRouting, updateNodeRouting } = vi.hoisted(() => ({
    listNodeRouting: vi.fn(),
    updateNodeRouting: vi.fn(),
}));
vi.mock("@/api/llm-routing", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/api/llm-routing")>();
    return {
        ...actual,
        listNodeRouting,
        updateNodeRouting,
    };
});

import {
    createLLMCredential,
    deleteLLMCredential,
    listLLMCredentials,
    listLLMProviders,
    probeLLMCredential,
    testLLMCredential,
    updateLLMCredential,
} from "@/api/llm-credentials";
import {
    deleteDataSourceCredential,
    listDataSourceCredentials,
    saveDataSourceCredential,
} from "@/api/data-source-credentials";

const PROVIDERS = [
    {
        provider: "deepseek",
        label: "DeepSeek",
        base_url: "https://api.deepseek.com/v1",
        requires_base_url: false,
    },
    {
        provider: "openai",
        label: "OpenAI",
        base_url: "https://api.openai.com/v1",
        requires_base_url: false,
    },
    {
        provider: "custom",
        label: "自定义（OpenAI 兼容）",
        base_url: null,
        requires_base_url: true,
    },
];

function credential(overrides: Record<string, unknown> = {}) {
    return {
        credential_id: "c1",
        name: "我的 DeepSeek",
        provider: "deepseek",
        provider_label: "DeepSeek",
        model: "deepseek-chat",
        base_url: "https://api.deepseek.com/v1",
        masked_key: "sk-…cdef",
        key_version: 1,
        is_default: true,
        status: "active",
        capabilities: {},
        last_verified_at: null,
        last_error: null,
        created_at: "2026-11-13T10:00:00Z",
        updated_at: "2026-11-13T10:00:00Z",
        ...overrides,
    };
}

function mountView() {
    return mount(ModelSettingsView, {
        global: {
            stubs: {
                Teleport: true,
            },
        },
    });
}

async function openRowActions(wrapper: ReturnType<typeof mountView>, credentialId: string) {
    await wrapper.get(`[data-test="model-actions-${credentialId}"]`).trigger("click");
}

async function openCreate(wrapper: ReturnType<typeof mountView>) {
    await wrapper.get('[data-test="model-create-open"]').trigger("click");
}

beforeEach(() => {
    vi.mocked(listLLMCredentials).mockReset();
    vi.mocked(listLLMProviders).mockReset();
    vi.mocked(createLLMCredential).mockReset();
    vi.mocked(updateLLMCredential).mockReset();
    vi.mocked(deleteLLMCredential).mockReset();
    vi.mocked(probeLLMCredential).mockReset();
    vi.mocked(testLLMCredential).mockReset();
    vi.mocked(listDataSourceCredentials).mockReset();
    vi.mocked(saveDataSourceCredential).mockReset();
    vi.mocked(deleteDataSourceCredential).mockReset();
    listNodeRouting.mockReset();
    listNodeRouting.mockResolvedValue([]);
    vi.mocked(listLLMProviders).mockResolvedValue(PROVIDERS as never);
    vi.mocked(listDataSourceCredentials).mockResolvedValue([] as never);
});

describe("ModelSettingsView", () => {
    it("空态说明「不添加也能用平台默认模型」", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);

        const wrapper = mountView();
        await flushPromises();

        const empty = wrapper.find('[data-test="models-empty"]');
        expect(empty.exists()).toBe(true);
        expect(empty.text()).toContain("平台默认模型");
    });

    it("列表展示名称、厂商、模型、脱敏 key 与默认标记", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential(),
        ] as never);

        const wrapper = mountView();
        await flushPromises();

        const row = wrapper.find('[data-test="model-row-c1"]');
        expect(row.exists()).toBe(true);
        expect(row.text()).toContain("我的 DeepSeek");
        expect(row.text()).toContain("DeepSeek");
        expect(row.text()).toContain("deepseek-chat");
        expect(row.text()).toContain("sk-…cdef");
        expect(row.text()).toContain("默认");
    });

    it("加载失败显示错误，而不是空态", async () => {
        vi.mocked(listLLMCredentials).mockRejectedValue(new Error("后端 500"));

        const wrapper = mountView();
        await flushPromises();

        expect(wrapper.find('[data-test="models-error"]').text()).toContain(
            "后端 500",
        );
        expect(wrapper.find('[data-test="models-empty"]').exists()).toBe(false);
    });

    it("新增凭据：首条自动勾选「设为默认」并提交明文", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(createLLMCredential).mockResolvedValue(credential() as never);

        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper
            .get('[data-test="model-name"]')
            .setValue("实验室共享 key");
        await wrapper.get('[data-test="model-id"]').setValue("deepseek-chat");
        await wrapper
            .get('[data-test="model-key"]')
            .setValue("sk-live-0123456789abcdef");
        await wrapper.get('[data-test="model-form"]').trigger("submit");
        await flushPromises();

        expect(createLLMCredential).toHaveBeenCalledWith({
            name: "实验室共享 key",
            provider: "deepseek",
            model: "deepseek-chat",
            api_key: "sk-live-0123456789abcdef",
            is_default: true,
            // 能力声明始终随创建提交（仅文本、无推理档位）；json_mode 由探测写入，未探测时为 false
            capabilities: { text: true, image: false, json_mode: false, reasoning_tiers: [] },
            // 未填容量 = 显式传 null（空串在 schema 层也按未填处理）
            context_window: null,
            max_output_tokens: null,
            // Issue #28：创建时始终带上平台回退开关，默认关闭
            allow_platform_fallback: false,
        });
    });

    it("自定义端点缺 base_url 时前端就拦住（不发请求）", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);

        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper.get('[data-test="model-name"]').setValue("中继站");
        await wrapper.get('[data-test="model-provider"]').trigger("click");
        await wrapper.get('[data-test="model-provider-option-custom"]').trigger("click");
        await wrapper.get('[data-test="model-id"]').setValue("gpt-4o-mini");
        await wrapper
            .get('[data-test="model-key"]')
            .setValue("sk-live-0123456789abcdef");
        await wrapper.get('[data-test="model-form"]').trigger("submit");
        await flushPromises();

        expect(wrapper.find('[data-test="models-error"]').text()).toContain(
            "base_url",
        );
        expect(createLLMCredential).not.toHaveBeenCalled();
    });

    it("设为默认调用 PATCH is_default", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential({
                credential_id: "c2",
                is_default: false,
                name: "备用",
            }),
        ] as never);
        vi.mocked(updateLLMCredential).mockResolvedValue(credential() as never);

        const wrapper = mountView();
        await flushPromises();

        await openRowActions(wrapper, "c2");
        await wrapper
            .get('[data-test="model-set-default-c2"]')
            .trigger("click");
        await flushPromises();

        expect(updateLLMCredential).toHaveBeenCalledWith("c2", {
            is_default: true,
        });
    });

    it("删除需要二次确认：第一次点击不发请求", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential(),
        ] as never);
        vi.mocked(deleteLLMCredential).mockResolvedValue(undefined);

        const wrapper = mountView();
        await flushPromises();

        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-delete-c1"]').trigger("click");
        await flushPromises();
        expect(deleteLLMCredential).not.toHaveBeenCalled();
        expect(
            wrapper.get('[data-test="model-confirm-delete-c1"]').text(),
        ).toContain("确认删除");

        await wrapper
            .get('[data-test="model-confirm-delete-c1"]')
            .trigger("click");
        await flushPromises();

        expect(deleteLLMCredential).toHaveBeenCalledWith("c1");
    });

    it("编辑时厂商不可改、留空 key 表示不更换", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential(),
        ] as never);
        vi.mocked(updateLLMCredential).mockResolvedValue(credential() as never);

        const wrapper = mountView();
        await flushPromises();

        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-edit-c1"]').trigger("click");
        expect(
            wrapper.get('[data-test="model-provider"]').attributes("disabled"),
        ).toBeDefined();

        await wrapper.get('[data-test="model-name"]').setValue("改名后的 key");
        await wrapper.get('[data-test="model-form"]').trigger("submit");
        await flushPromises();

        const payload = vi.mocked(updateLLMCredential).mock.calls[0][1];
        expect(payload).toMatchObject({
            name: "改名后的 key",
            model: "deepseek-chat",
        });
        expect("api_key" in payload).toBe(false);
    });

    it("厂商目录加载失败不影响已有凭据展示", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential(),
        ] as never);
        vi.mocked(listLLMProviders).mockRejectedValue(new Error("目录不可用"));

        const wrapper = mountView();
        await flushPromises();

        expect(wrapper.find('[data-test="model-row-c1"]').exists()).toBe(true);
        // 凭据列表正常时不该弹错误横幅（局部失败不连坐）
        expect(wrapper.find('[data-test="models-error"]').exists()).toBe(false);
    });

    it("表单测试连接成功后填充模型候选，并替用户填第一个模型", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(probeLLMCredential).mockResolvedValue({
            ok: true,
            latency_ms: 42,
            models: ["deepseek-chat", "deepseek-reasoner"],
            error: null,
            credential_status: null,
        });

        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper
            .get('[data-test="model-key"]')
            .setValue("sk-live-0123456789abcdef");
        await wrapper.get('[data-test="model-probe"]').trigger("click");
        await flushPromises();

        // 只测配置，不落库
        expect(probeLLMCredential).toHaveBeenCalledWith({
            provider: "deepseek",
            api_key: "sk-live-0123456789abcdef",
        });
        expect(
            wrapper.get('[data-test="model-probe-result"]').text(),
        ).toContain("42ms");
        // 拉到模型后「模型名」变成自定义下拉，并替用户选第一个（省得手打错名字 404）
        const selectTrigger = wrapper.get('[data-test="model-select"]');
        expect(selectTrigger.attributes("data-value")).toBe("deepseek-chat");
        await selectTrigger.trigger("click");
        // 2 个真实模型 + 1 个「自定义…」
        expect(
            wrapper.findAll('[data-test^="model-select-option-"]'),
        ).toHaveLength(3);
        expect(createLLMCredential).not.toHaveBeenCalled();
    });

    it("下拉里选「自定义」切回手填，可返回下拉", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(probeLLMCredential).mockResolvedValue({
            ok: true,
            latency_ms: 42,
            models: ["deepseek-chat"],
            error: null,
            credential_status: null,
        });

        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper
            .get('[data-test="model-key"]')
            .setValue("sk-live-0123456789abcdef");
        await wrapper.get('[data-test="model-probe"]').trigger("click");
        await flushPromises();

        // 厂商 /models 列不全时选「自定义」手填
        await wrapper.get('[data-test="model-select"]').trigger("click");
        await wrapper.get('[data-test="model-select-option-__custom__"]').trigger("click");
        const input = wrapper.get('[data-test="model-id"]');
        await input.setValue("my-relay-model");
        expect(
            wrapper.find('[data-test="model-back-to-select"]').exists(),
        ).toBe(true);

        await wrapper.get('[data-test="model-name"]').setValue("中继模型");
        await wrapper
            .get('[data-test="model-key"]')
            .setValue("sk-live-0123456789abcdef");
        await wrapper.get('[data-test="model-form"]').trigger("submit");
        await flushPromises();

        expect(createLLMCredential).toHaveBeenCalledWith(
            expect.objectContaining({ model: "my-relay-model" }),
        );
    });

    it("预设按钮一键填上下文与最大输出，随凭据一起提交", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(createLLMCredential).mockResolvedValue(credential() as never);

        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper.get('[data-test="model-name"]').setValue("长上下文模型");
        await wrapper
            .get('[data-test="model-id"]')
            .setValue("long-context-model");
        await wrapper
            .get('[data-test="model-key"]')
            .setValue("sk-live-0123456789abcdef");
        await wrapper.get('[data-test="model-preset-0"]').trigger("click");

        // 预设落到两个输入框（用户可再手改）
        expect(
            (
                wrapper.get('[data-test="model-context"]')
                    .element as HTMLInputElement
            ).value,
        ).toBe("1000000");
        expect(
            (
                wrapper.get('[data-test="model-output"]')
                    .element as HTMLInputElement
            ).value,
        ).toBe("128000");

        await wrapper.get('[data-test="model-form"]').trigger("submit");
        await flushPromises();

        expect(createLLMCredential).toHaveBeenCalledWith(
            expect.objectContaining({
                context_window: 1_000_000,
                max_output_tokens: 128_000,
            }),
        );
    });

    it("清空容量输入 = 显式清除（update 传 null）", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential({ context_window: 200_000, max_output_tokens: 64_000 }),
        ] as never);
        vi.mocked(updateLLMCredential).mockResolvedValue(credential() as never);

        const wrapper = mountView();
        await flushPromises();
        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-edit-c1"]').trigger("click");

        await wrapper.get('[data-test="model-context"]').setValue("");
        await wrapper.get('[data-test="model-output"]').setValue("");
        await wrapper.get('[data-test="model-form"]').trigger("submit");
        await flushPromises();

        expect(updateLLMCredential).toHaveBeenCalledWith(
            "c1",
            expect.objectContaining({
                context_window: null,
                max_output_tokens: null,
            }),
        );
    });

    it("表单测试连接失败时展示厂商错误，不填模型", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(probeLLMCredential).mockResolvedValue({
            ok: false,
            latency_ms: 30,
            models: [],
            error: "401 密钥被拒绝",
            credential_status: null,
        });

        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper
            .get('[data-test="model-key"]')
            .setValue("sk-live-0123456789abcdef");
        await wrapper.get('[data-test="model-probe"]').trigger("click");
        await flushPromises();

        expect(
            wrapper.get('[data-test="model-probe-result"]').text(),
        ).toContain("401 密钥被拒绝");
        expect(
            (wrapper.get('[data-test="model-id"]').element as HTMLInputElement)
                .value,
        ).toBe("");
    });

    it("没填 key 就点测试：本地拦住，不发请求", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);

        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper.get('[data-test="model-probe"]').trigger("click");
        await flushPromises();

        expect(probeLLMCredential).not.toHaveBeenCalled();
        expect(wrapper.get('[data-test="model-probe-error"]').text()).toContain(
            "API Key",
        );
    });

    it("编辑态留空 key 时按 credential_id 测试（不发明文）", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential(),
        ] as never);
        vi.mocked(probeLLMCredential).mockResolvedValue({
            ok: true,
            latency_ms: 20,
            models: ["deepseek-chat"],
            error: null,
            credential_status: "active",
        });

        const wrapper = mountView();
        await flushPromises();
        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-edit-c1"]').trigger("click");
        await wrapper.get('[data-test="model-probe"]').trigger("click");
        await flushPromises();

        expect(probeLLMCredential).toHaveBeenCalledWith({
            credential_id: "c1",
        });
    });

    it("列表「测试」失败：报错并刷新（状态可能被标为 invalid）", async () => {
        vi.mocked(listLLMCredentials)
            .mockResolvedValueOnce([credential()] as never)
            .mockResolvedValueOnce([
                credential({ status: "invalid", last_error: "密钥被拒绝" }),
            ] as never);
        vi.mocked(testLLMCredential).mockResolvedValue({
            ok: false,
            latency_ms: 25,
            models: [],
            error: "密钥被拒绝",
            credential_status: "invalid",
        });

        const wrapper = mountView();
        await flushPromises();

        await wrapper.get('[data-test="model-test-c1"]').trigger("click");
        await flushPromises();

        expect(testLLMCredential).toHaveBeenCalledWith("c1");
        expect(wrapper.get('[data-test="models-error"]').text()).toContain(
            "密钥被拒绝",
        );
        expect(wrapper.get('[data-test="model-row-c1"]').text()).toContain(
            "校验失败",
        );
    });

    it("搜索按名称/厂商/模型过滤，并显示总数", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential(),
            credential({
                credential_id: "c2",
                name: "备用 OpenAI",
                provider: "openai",
                provider_label: "OpenAI",
                model: "gpt-4o-mini",
                is_default: false,
            }),
        ] as never);

        const wrapper = mountView();
        await flushPromises();

        expect(wrapper.get('[data-test="model-count"]').text()).toContain(
            "共 2 把",
        );
        expect(wrapper.find('[data-test="model-row-c1"]').exists()).toBe(true);
        expect(wrapper.find('[data-test="model-row-c2"]').exists()).toBe(true);

        // 按厂商搜（300ms 防抖生效，清空立即恢复全量）
        vi.useFakeTimers();
        try {
            await wrapper.get('[data-test="model-search"]').setValue("openai");
            // 300ms 内仍保留旧列表，避免高频闪烁
            vi.advanceTimersByTime(150);
            await flushPromises();
            expect(wrapper.find('[data-test="model-row-c1"]').exists()).toBe(true);

            vi.advanceTimersByTime(150);
            await flushPromises();
            expect(wrapper.find('[data-test="model-row-c1"]').exists()).toBe(false);
            expect(wrapper.find('[data-test="model-row-c2"]').exists()).toBe(true);

            // 按模型名搜
            await wrapper.get('[data-test="model-search"]').setValue("deepseek");
            vi.advanceTimersByTime(300);
            await flushPromises();
            expect(wrapper.find('[data-test="model-row-c1"]').exists()).toBe(true);
            expect(wrapper.find('[data-test="model-row-c2"]').exists()).toBe(false);

            // 清空输入立即恢复全量，无需等待 300ms
            await wrapper.get('[data-test="model-search"]').setValue("");
            await flushPromises();
            expect(wrapper.find('[data-test="model-row-c1"]').exists()).toBe(true);
            expect(wrapper.find('[data-test="model-row-c2"]').exists()).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("搜索无结果时隐藏空 ul 并给出明确空态与清除按钮，而不是空白列表", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([
            credential(),
        ] as never);

        const wrapper = mountView();
        await flushPromises();

        vi.useFakeTimers();
        try {
            await wrapper
                .get('[data-test="model-search"]')
                .setValue("不存在的模型");
            vi.advanceTimersByTime(300);
            await flushPromises();

            expect(wrapper.find('[data-test="models-list"]').exists()).toBe(false);
            const hint = wrapper.get('[data-test="models-no-match"]');
            expect(hint.text()).toContain("不存在的模型");
            expect(wrapper.find('[data-test="models-clear-search"]').exists()).toBe(true);
            // 总数仍显示真实条数，便于用户知道「不是被删了」
            expect(wrapper.get('[data-test="model-count"]').text()).toContain(
                "共 1 把",
            );

            await wrapper.get('[data-test="models-clear-search"]').trigger("click");
            await flushPromises();
            expect(wrapper.find('[data-test="models-list"]').exists()).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("路由覆盖卡片使用全中文文案，且加载态下节点路由下拉框不为空白（Issue #56）", async () => {
        vi.mocked(listLLMCredentials).mockReturnValue(
            new Promise(() => undefined) as never,
        );
        const wrapper = mountView();

        // 加载态下每个节点路由下拉框默认选中空值「跟随任务勾选的模型」
        const firstSelect = wrapper.get('[data-test="routing-select-planner"]');
        expect(firstSelect.attributes("data-value")).toBe("");
        expect(firstSelect.text()).toContain("跟随任务勾选的模型");

        const meter = wrapper.get('[data-test="context-meter"]').text();
        expect(meter).toContain("节点路由覆盖");
        expect(meter).toContain("已路由");
        expect(meter).toContain("个跟随任务");
        expect(meter).not.toContain("Routing coverage");
        expect(meter).not.toContain("nodes routed");
        expect(meter).not.toContain("follow task");
    });

    it("删除确认条位于 model-row 内部，支持取消且删除失败时不关闭", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([credential()] as never);
        vi.mocked(deleteLLMCredential).mockRejectedValueOnce(new Error("删除受限"));

        const wrapper = mountView();
        await flushPromises();

        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-delete-c1"]').trigger("click");
        await flushPromises();

        const row = wrapper.get('[data-test="model-row-c1"]');
        const confirmBtn = row.find('[data-test="model-confirm-delete-c1"]');
        const cancelBtn = row.find('[data-test="model-cancel-delete-c1"]');
        expect(confirmBtn.exists()).toBe(true);
        expect(cancelBtn.exists()).toBe(true);
        expect(row.text()).toContain("不影响历史任务");

        // 点击取消销毁确认条
        await cancelBtn.trigger("click");
        await flushPromises();
        expect(row.find('[data-test="model-confirm-delete-c1"]').exists()).toBe(false);
        expect(deleteLLMCredential).not.toHaveBeenCalled();

        // 再次点击删除并确认，失败时保留确认条且展示 ErrorBanner
        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-delete-c1"]').trigger("click");
        await flushPromises();
        await wrapper.get('[data-test="model-confirm-delete-c1"]').trigger("click");
        await flushPromises();
        expect(wrapper.find('[data-test="models-error"]').text()).toContain("删除受限");
        expect(row.find('[data-test="model-confirm-delete-c1"]').exists()).toBe(true);
    });

    it("推理档位删除按钮不再使用裸 ✕ 文案", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        await wrapper.get('[data-test="model-tier-add"]').trigger("click");
        const removeBtn = wrapper.get('button[aria-label="删除档位 1"]');
        expect(removeBtn.text()).not.toContain("✕");
    });

    it("保存节点路由失败显示 ErrorBanner(routing-error) 并可关闭，不再渲染成灰字 routing-message", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([credential()] as never);
        updateNodeRouting.mockRejectedValueOnce(new Error("路由保存异常"));

        const wrapper = mountView();
        await flushPromises();

        await wrapper.get('[data-test="routing-save"]').trigger("click");
        await flushPromises();

        expect(wrapper.find('[data-test="routing-message"]').exists()).toBe(false);
        const err = wrapper.get('[data-test="routing-error"]');
        expect(err.text()).toContain("路由保存异常");

        await err.get("button").trigger("click");
        await flushPromises();
        updateNodeRouting.mockRejectedValueOnce(new Error("路由保存异常"));
        await wrapper.get('[data-test="routing-save"]').trigger("click");
        await flushPromises();
        expect(wrapper.get('[data-test="routing-error"]').text()).toContain("路由保存异常");
    });

    it("回退说明文本使用 <strong> 渲染强调，不裸露 Markdown 星号（W4）", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        const wrapper = mountView();
        await flushPromises();
        await openCreate(wrapper);

        const fallbackLabel = wrapper.get('[data-test="model-allow-fallback"]').element.closest("label");
        expect(fallbackLabel).not.toBeNull();
        expect(fallbackLabel!.textContent).toContain("按平台计费");
        expect(fallbackLabel!.innerHTML).toContain("<strong>按平台计费</strong>");
        expect(fallbackLabel!.innerHTML).not.toContain("**");
    });

    // ===== 万方中文文献源（Issue #67 BYOK）=====
    it("万方卡片展示获取 Key 指引与外链，未配置时提供输入框", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);

        const wrapper = mountView();
        await flushPromises();

        const card = wrapper.get('[data-test="wanfang-byok-card"]');
        expect(card.text()).toContain("万方中文文献源（BYOK）");
        expect(card.text()).toContain("未配置");
        expect(card.find('[data-test="wanfang-key"]').exists()).toBe(true);
        expect(card.find('[data-test="wanfang-save"]').exists()).toBe(true);

        const link = card.get('[data-test="wanfang-get-key-link"]');
        expect(link.attributes("href")).toBe(
            "https://www.wfdata.com/skill-api?tab=mine",
        );
        expect(link.attributes("target")).toBe("_blank");
        expect(link.attributes("rel")).toContain("noopener");
    });

    it("保存万方 Key 后展示脱敏掩码，不再回显明文", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(saveDataSourceCredential).mockResolvedValue({
            provider: "wanfang",
            configured: true,
            key_mask: "38704_****02cc",
            status: "active",
            updated_at: "2026-11-26T06:00:00Z",
        } as never);

        const wrapper = mountView();
        await flushPromises();

        await wrapper
            .get('[data-test="wanfang-key"]')
            .setValue("38704_abcdefgh02cc");
        await wrapper.get('[data-test="wanfang-save"]').trigger("click");
        await flushPromises();

        expect(saveDataSourceCredential).toHaveBeenCalledWith(
            "wanfang",
            "38704_abcdefgh02cc",
        );
        const card = wrapper.get('[data-test="wanfang-byok-card"]');
        expect(card.text()).toContain("已配置");
        expect(card.text()).toContain("38704_****02cc");
        expect(card.text()).not.toContain("38704_abcdefgh02cc");
        expect(card.find('[data-test="wanfang-delete"]').exists()).toBe(true);
    });

    it("删除万方 Key 走二次确认，确认后调用接口并回到未配置", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(listDataSourceCredentials).mockResolvedValue([
            {
                provider: "wanfang",
                configured: true,
                key_mask: "38704_****02cc",
                status: "active",
                updated_at: "2026-11-26T06:00:00Z",
            },
        ] as never);
        vi.mocked(deleteDataSourceCredential).mockResolvedValue(
            undefined as never,
        );

        const wrapper = mountView();
        await flushPromises();

        await wrapper.get('[data-test="wanfang-delete"]').trigger("click");
        await flushPromises();
        expect(
            wrapper.find('[data-test="wanfang-confirm-delete"]').exists(),
        ).toBe(true);

        await wrapper
            .get('[data-test="wanfang-confirm-delete-confirm"]')
            .trigger("click");
        await flushPromises();

        expect(deleteDataSourceCredential).toHaveBeenCalledWith("wanfang");
        expect(wrapper.get('[data-test="wanfang-byok-card"]').text()).toContain(
            "未配置",
        );
    });

    it("数据源状态加载失败时按未配置展示，不影响模型列表", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(listDataSourceCredentials).mockRejectedValue(
            new Error("datasource 500"),
        );

        const wrapper = mountView();
        await flushPromises();

        expect(wrapper.find('[data-test="models-error"]').exists()).toBe(false);
        expect(wrapper.get('[data-test="wanfang-byok-card"]').text()).toContain(
            "未配置",
        );
    });

    it("编辑高权限凭据后再打开添加表单会复位回退开关与 json_mode，切厂商清旧探测并在行内显示测试反馈（Wave 1A）", async () => {
        const highPrivCred = {
            credential_id: "c1",
            name: "主力 DeepSeek",
            provider: "deepseek",
            provider_label: "DeepSeek",
            model: "deepseek-chat",
            base_url: "https://api.deepseek.com",
            masked_key: "sk-…1234",
            is_default: true,
            status: "active",
            last_error: null,
            last_verified_at: null,
            context_window: 128000,
            max_output_tokens: 8192,
            allow_platform_fallback: true,
            capabilities: { text: true, image: false, json_mode: true, reasoning_tiers: [] },
        };
        vi.mocked(listLLMCredentials).mockResolvedValue([highPrivCred] as never);
        vi.mocked(probeLLMCredential).mockResolvedValue({
            ok: true,
            latency_ms: 25,
            models: ["deepseek-chat"],
            error: null,
        } as never);
        vi.mocked(testLLMCredential).mockResolvedValue({
            ok: false,
            latency_ms: 100,
            models: [],
            error: "401 Unauthorized",
        } as never);
        vi.mocked(createLLMCredential).mockResolvedValue(highPrivCred as never);

        const wrapper = mountView();
        await flushPromises();

        // 1) 编辑高权限凭据后取消，再点添加模型：必须复位 allow_platform_fallback 与 json_mode
        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-edit-c1"]').trigger("click");
        expect(wrapper.find('[data-test="model-editing-badge"]').exists()).toBe(true);
        await wrapper.get('[data-test="model-cancel"]').trigger("click");

        await wrapper.get('[data-test="model-create-open"]').trigger("click");
        await wrapper.get('[data-test="model-key"]').setValue("sk-test-new-key-9999");
        await wrapper.get('[data-test="model-probe"]').trigger("click");
        await flushPromises();
        expect(wrapper.find('[data-test="model-probe-result"]').exists()).toBe(true);

        // 切换厂商：自动清空上一家探测结果
        await wrapper.get('[data-test="model-provider"]').trigger("click");
        await wrapper.get('[data-test="model-provider-option-openai"]').trigger("click");
        await flushPromises();
        expect(wrapper.find('[data-test="model-probe-result"]').exists()).toBe(false);

        await wrapper.get('[data-test="model-name"]').setValue("新 OpenAI");
        await wrapper.get('[data-test="model-id"]').setValue("gpt-4o-mini");
        await wrapper.get('[data-test="model-submit"]').trigger("submit");
        await flushPromises();

        expect(createLLMCredential).toHaveBeenCalledWith(
            expect.objectContaining({
                allow_platform_fallback: false,
                capabilities: expect.objectContaining({ json_mode: false }),
            }),
        );

        // 2) 单行测试失败时在对应行内呈现就近反馈
        await wrapper.get('[data-test="model-test-c1"]').trigger("click");
        await flushPromises();
        expect(wrapper.get('[data-test="model-row-feedback-c1"]').text()).toContain("401 Unauthorized");
    });

    it("Wave 3A：高级参数默认折叠、回退说明随开关联动、凭据展示容量与 planner 禁用未通过 JSON 探测模型", async () => {
        const noJsonCred = credential({
            credential_id: "c-nojson",
            name: "未探测模型",
            model: "deepseek-chat",
            context_window: 128000,
            max_output_tokens: 16000,
            allow_platform_fallback: true,
            capabilities: { text: true, image: false, json_mode: false, reasoning_tiers: [] },
        });
        const readyCred = credential({
            credential_id: "c-ready",
            name: "规划就绪模型",
            model: "deepseek-reasoner",
            capabilities: { text: true, image: false, json_mode: true, reasoning_tiers: [] },
        });

        // 1) 无凭据时节点路由不铺 6 个空壳下拉，而是展示引导
        vi.mocked(listLLMCredentials).mockResolvedValueOnce([] as never);
        const emptyWrapper = mountView();
        await flushPromises();
        expect(emptyWrapper.find('[data-test="node-routing-empty"]').exists()).toBe(true);
        emptyWrapper.unmount();

        // 2) 有凭据时卡片展示容量与回退徽标，planner 下拉禁用未过 JSON 探测的凭据
        vi.mocked(listLLMCredentials).mockResolvedValueOnce([noJsonCred, readyCred] as never);
        const wrapper = mountView();
        await flushPromises();

        expect(wrapper.get('[data-test="model-capacity-badge"]').text()).toContain("128K / 16K");
        expect(wrapper.get('[data-test="model-fallback-badge"]').text()).toContain("允许回退平台");

        const plannerTrigger = wrapper.get('[data-test="routing-select-planner"]');
        await plannerTrigger.trigger("click");
        const noJsonOption = wrapper.get('[data-test="routing-select-planner-option-c-nojson"]');
        const readyOption = wrapper.get('[data-test="routing-select-planner-option-c-ready"]');
        expect(noJsonOption.attributes("disabled")).toBeDefined();
        expect(noJsonOption.text()).toContain("需先探测 JSON");
        expect(readyOption.attributes("disabled")).toBeUndefined();

        // 3) 打开新增表单：高级区默认折叠，勾选回退开关后底部提示动态更新
        await openCreate(wrapper);
        expect(wrapper.get('[data-test="model-advanced-toggle"]').attributes("aria-expanded")).toBe("false");
        expect(wrapper.get('[data-test="model-fallback-notice"]').text()).toContain("不会自动改用平台模型");

        await wrapper.get('[data-test="model-advanced-toggle"]').trigger("click");
        expect(wrapper.get('[data-test="model-advanced-toggle"]').attributes("aria-expanded")).toBe("true");
        await wrapper.get('[data-test="model-allow-fallback"]').setValue(true);
        await flushPromises();
        expect(wrapper.get('[data-test="model-fallback-notice"]').text()).toContain("已启用失败回退");
    });

    it("Wave 3B：设为默认 0ms 乐观切换，不重复拉取厂商目录，失败可靠回滚原默认", async () => {
        const c1 = credential({ credential_id: "c1", name: "主力模型", is_default: true });
        const c2 = credential({ credential_id: "c2", name: "备用模型", is_default: false });
        vi.mocked(listLLMCredentials).mockResolvedValueOnce([c1, c2] as never);

        let resolveSetDefault!: (v: unknown) => void;
        vi.mocked(updateLLMCredential)
            .mockImplementationOnce(() => new Promise((r) => { resolveSetDefault = r; }) as never)
            .mockRejectedValueOnce(new Error("设置默认失败"));

        const wrapper = mountView();
        await flushPromises();
        const providerCallsBefore = vi.mocked(listLLMProviders).mock.calls.length;

        // 1) 点击设为默认：请求未返回前，0ms 即见 c2 切为默认且不再显示「设为默认」按钮
        await openRowActions(wrapper, "c2");
        await wrapper.get('[data-test="model-set-default-c2"]').trigger("click");
        expect(wrapper.get('[data-test="model-row-c2"]').text()).toContain("默认");
        expect(wrapper.find('[data-test="model-set-default-c2"]').exists()).toBe(false);

        resolveSetDefault({ ...c2, is_default: true });
        await flushPromises();
        expect(vi.mocked(listLLMProviders).mock.calls.length).toBe(providerCallsBefore);

        // 2) 切回 c1 失败：回滚为 c2 默认，并展示错误信息
        await openRowActions(wrapper, "c1");
        await wrapper.get('[data-test="model-set-default-c1"]').trigger("click");
        await flushPromises();
        expect(wrapper.get('[data-test="model-row-c2"]').text()).toContain("默认");
        expect(wrapper.get('[data-test="models-error"]').text()).toContain("设置默认失败");
    });

    it("Wave 4：节点路由加载失败时报错重试并禁用保存按钮，防误清空数据库", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([credential()] as never);
        listNodeRouting.mockRejectedValueOnce(new Error("路由读取超时"));

        const wrapper = mountView();
        await flushPromises();

        expect(wrapper.get('[data-test="routing-error"]').text()).toContain("路由读取超时");
        expect(wrapper.get('[data-test="routing-save"]').attributes("disabled")).toBeDefined();

        listNodeRouting.mockResolvedValueOnce([]);
        await wrapper.get('[data-test="routing-error"] button').trigger("click");
        await flushPromises();
        expect(wrapper.find('[data-test="routing-error"]').exists()).toBe(false);
        expect(wrapper.get('[data-test="routing-save"]').attributes("disabled")).toBeUndefined();
    });

    it("方案 B：空态点击快捷厂商卡片预选厂商打开居中弹窗，万方已配置态默认收起替换框", async () => {
        vi.mocked(listLLMCredentials).mockResolvedValue([] as never);
        vi.mocked(listDataSourceCredentials).mockResolvedValue([
            {
                provider: "wanfang",
                configured: true,
                key_mask: "38704_****02cc",
                status: "active",
                updated_at: "2026-11-26T06:00:00Z",
            },
        ] as never);

        const wrapper = mountView();
        await flushPromises();

        // 已配置万方默认只展示脱敏掩码，不暴露输入框；点「更换 Key」才展开
        expect(wrapper.find('[data-test="wanfang-key"]').exists()).toBe(false);
        await wrapper.get('[data-test="wanfang-replace-toggle"]').trigger("click");
        expect(wrapper.find('[data-test="wanfang-key"]').exists()).toBe(true);

        // 点击空态快捷厂商卡片 -> 打开弹窗并预选对应厂商（且渲染官方 SVG 徽标）
        const openaiQuickBtn = wrapper.get('[data-test="quick-provider-openai"]');
        expect(openaiQuickBtn.find("svg").exists()).toBe(true);
        await openaiQuickBtn.trigger("click");
        await flushPromises();
        expect(wrapper.find('[data-test="model-form-dialog"]').exists()).toBe(true);
        expect(wrapper.get('[data-test="model-provider"]').attributes("data-value")).toBe(
            "openai",
        );
    });
});
