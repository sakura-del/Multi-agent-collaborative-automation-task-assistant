import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";

import PlanView from "@/views/PlanView.vue";

vi.mock("@/api/billing", () => ({
  getBillingUsage: vi.fn(),
  listBillingPlans: vi.fn(),
  exportBillingUsageCsv: vi.fn(),
  getBillingUsageCost: vi.fn(),
  redeemBillingCode: vi.fn(),
}));

const { toastSuccess } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({
  toastSuccess,
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
}));

import {
  exportBillingUsageCsv,
  getBillingUsage,
  getBillingUsageCost,
  listBillingPlans,
  redeemBillingCode,
} from "@/api/billing";

function usage(overrides: Record<string, unknown> = {}) {
  return {
    period_key: "2026-10",
    reviews_used: 3,
    monthly_reviews: 10,
    reviews_remaining: 7,
    plan_id: "student",
    plan_name: "学生版",
    // 权益字段（2026-10-26 后端新增）
    allow_team: true,
    allow_api_access: false,
    max_workspaces: 1,
    max_seats_per_workspace: 3,
    price_cents: 1900,
    period_end: "2026-11-22T13:39:27+08:00",
    seats_purchased: 1,
    model_usage: {
      period_key: "2026-10",
      platform: { tasks: 3, tokens: 12000 },
      byok: { tasks: 1, tokens: 4000 },
      total: { tasks: 4, tokens: 16000 },
    },
    ...overrides,
  };
}

function plan(overrides: Record<string, unknown> = {}) {
  return {
    plan_id: "free",
    name: "免费版",
    monthly_reviews: 1,
    max_workspaces: 0,
    max_seats_per_workspace: 0,
    allow_api_access: false,
    allow_team: false,
    price_cents: 0,
    description: "每月 1 篇综述",
    ...overrides,
  };
}


function modelCost(overrides: Record<string, unknown> = {}) {
  return {
    period_key: "2026-10",
    currency: "USD",
    total_cost: "1.250285",
    unpriced_tokens: 0,
    split_estimated_tokens: 1000,
    models: [
      {
        provider: "deepseek",
        model: "deepseek-chat",
        is_byok: true,
        model_source: "task_snapshot",
        tasks: 1,
        prompt_tokens: 0,
        completion_tokens: 1000000,
        total_tokens: 1000000,
        input_cost: "0.000000",
        output_cost: "1.100000",
        total_cost: "1.100000",
        input_price_per_mtok: "0.27",
        output_price_per_mtok: "1.10",
        priced: true,
        split_estimated: false,
      },
      {
        provider: "openai",
        model: "gpt-4o-mini",
        is_byok: false,
        model_source: "platform_default",
        tasks: 2,
        prompt_tokens: 1000700,
        completion_tokens: 300,
        total_tokens: 1001000,
        input_cost: "0.150105",
        output_cost: "0.000180",
        total_cost: "0.150285",
        input_price_per_mtok: "0.15",
        output_price_per_mtok: "0.60",
        priced: true,
        split_estimated: true,
      },
    ],
    ...overrides,
  };
}

const PLANS = [
  plan(),
  plan({
    plan_id: "student",
    name: "学生版",
    monthly_reviews: 10,
    max_workspaces: 1,
    max_seats_per_workspace: 3,
    allow_team: true,
    price_cents: 1900,
    description: "每月 10 篇，支持团队协作与导师批注（3 席位）",
  }),
  plan({
    plan_id: "pro",
    name: "专业版",
    monthly_reviews: 50,
    max_workspaces: 5,
    max_seats_per_workspace: 10,
    allow_api_access: true,
    allow_team: true,
    price_cents: 6900,
    description: "每月 50 篇，开放 API 与 MCP 接入（10 席位）",
  }),
  plan({
    plan_id: "institution",
    name: "机构版",
    monthly_reviews: -1,
    max_workspaces: 100,
    max_seats_per_workspace: 200,
    allow_api_access: true,
    allow_team: true,
    price_cents: 199900,
    description: "篇数不限，按席位计价，支持统一身份与审计",
  }),
];

function mountView() {
  return mount(PlanView);
}

beforeEach(() => {
  vi.mocked(getBillingUsage).mockReset();
  vi.mocked(listBillingPlans).mockReset();
  vi.mocked(exportBillingUsageCsv).mockReset();
  vi.mocked(getBillingUsageCost).mockReset();
  vi.mocked(redeemBillingCode).mockReset();
  toastSuccess.mockReset();
});

describe("PlanView", () => {
  it("展示当前套餐与本月用量", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const current = wrapper.find('[data-test="plan-current"]');
    expect(current.exists()).toBe(true);
    expect(current.text()).toContain("学生版");
    expect(current.text()).toContain("3");
    expect(current.text()).toContain("10");
  });

  it("进度条宽度按已用/额度计算", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage({ reviews_used: 5 }) as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const bar = wrapper.find('[data-test="plan-progress-bar"]');
    expect(bar.exists()).toBe(true);
    expect(bar.attributes("style")).toContain("50%");
  });

  it("不限篇数时不显示进度条，显示「不限」", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({
        plan_id: "institution",
        plan_name: "机构版",
        monthly_reviews: -1,
        reviews_remaining: null,
        reviews_used: 42,
        allow_team: true,
        allow_api_access: true,
        max_workspaces: 100,
        max_seats_per_workspace: 200,
        price_cents: 199900,
        seats_purchased: 5,
      }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="plan-progress-bar"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plan-current"]').text()).toContain("不限");
  });

  it("列出套餐并标出当前套餐", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const cards = wrapper.findAll('[data-test^="plan-card-"]');
    expect(cards.length).toBe(4);
    expect(wrapper.find('[data-test="plan-card-student"]').attributes("data-current")).toBe(
      "true",
    );
    expect(wrapper.find('[data-test="plan-card-free"]').attributes("data-current")).toBe(
      "false",
    );
  });

  it("价格以元展示（分转元）", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="plan-card-student"]').text()).toContain("19");
    expect(wrapper.find('[data-test="plan-card-pro"]').text()).toContain("69");
    expect(wrapper.find('[data-test="plan-card-free"]').text()).toContain("免费");
    // 机构版 199900 分 = ¥1999（不是 ¥1999.00，也不是 ¥19.99）
    expect(wrapper.find('[data-test="plan-card-institution"]').text()).toContain("1999");
  });

  it("功能对照：团队与 API 的可用性", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const freeCard = wrapper.find('[data-test="plan-card-free"]');
    expect(freeCard.text()).toContain("团队");
    expect(freeCard.text()).toContain("不支持");

    const proCard = wrapper.find('[data-test="plan-card-pro"]');
    expect(proCard.text()).toContain("支持");
  });

  it("加载失败显示错误横幅", async () => {
    vi.mocked(getBillingUsage).mockRejectedValue(new Error("boom"));
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="error-banner"]').exists()).toBe(true);
  });

  it("免费档提示可升级（不显示「联系管理员」这类无用引导）", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({
        plan_id: "free",
        plan_name: "免费版",
        monthly_reviews: 1,
        reviews_used: 1,
        reviews_remaining: 0,
        allow_team: false,
        allow_api_access: false,
        max_workspaces: 0,
        max_seats_per_workspace: 0,
        price_cents: 0,
        period_end: null,
        seats_purchased: null,
      }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const hint = wrapper.find('[data-test="plan-upgrade-hint"]');
    expect(hint.exists()).toBe(true);
    expect(hint.text()).toContain("升级");
  });
});

/**
 * 重设计新增断言（2026-10-26）。
 *
 * 下面每条都对应一次**真实取证**（服务器 + Playwright 结构导出），
 * 不是版式偏好：
 *
 * | 取证 | 事实 |
 * | --- | --- |
 * | `DEMO_CURRENT_CARD.mentionsTeam/Api/Seats/Workspace` 全为 false | 当前卡只有「机构版 2026-10 3/不限篇」，三项权益一条都没有 |
 * | 页面上唯一可点元素是导航链接 + 一个空按钮 | 免费版用户被告知「升级套餐可立即继续」，但页面上**没有任何升级入口** |
 * | `FREE_PROGRESS_BAR.backgroundColor = oklch(0.62 0.19 250)`（主色蓝） | 额度用尽（100%）时进度条仍是「健康」的蓝色 |
 * | `LOADING_STATE.textLen = 8`（只有两个标题） | 加载中页面空白，无加载态 |
 * | `ERROR_STATE.planCardCount = 0` | usage 接口失败连带清空套餐列表（plans 其实成功了） |
 * | 当前卡 `text` 含 `2026-10` 但无到期日 | 用量周期被当成「订阅到期」展示 |
 */
describe("PlanView 重设计（2026-10-26）", () => {
  it("当前套餐卡必须显示权益，而不是只有名字和篇数", async () => {
    // 取证：当前卡 text = "机构版 2026-10 3 / 不限 篇"，mentionsTeam/Api/Seats 全 false。
    // 用户要判断「该不该升级」得自己去下面四张卡里对照找。
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({
        plan_id: "institution",
        plan_name: "机构版",
        monthly_reviews: -1,
        reviews_remaining: null,
        reviews_used: 3,
        allow_team: true,
        allow_api_access: true,
        max_workspaces: 100,
        max_seats_per_workspace: 200,
        price_cents: 199900,
        seats_purchased: 5,
      }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const entitlements = wrapper.find('[data-test="plan-entitlements"]');
    expect(entitlements.exists()).toBe(true);
    const text = entitlements.text();
    // 四项权益都要在
    expect(text).toContain("团队");
    expect(text).toContain("API");
    expect(text).toContain("工作区");
    expect(text).toContain("席位");
    // 数值必须来自后端字段，不是硬编码
    expect(text).toContain("100");
    expect(text).toContain("200");
  });

  it("订阅到期日必须显示，且与用量周期分开", async () => {
    // 取证：页面只有 `2026-10`（用量周期），没有订阅到期日。
    // 两者含义不同：用量按月重置，订阅按购买日+30天到期。
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({ period_end: "2026-11-22T13:39:27+08:00" }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const periodEnd = wrapper.find('[data-test="plan-period-end"]');
    expect(periodEnd.exists()).toBe(true);
    // 2026-11-22 必须出现（日期格式随 locale，只断言年月日关键片段）
    expect(periodEnd.text()).toMatch(/2026/);
    expect(periodEnd.text()).toContain("11");
    expect(periodEnd.text()).toContain("22");

    // 用量周期与到期日是两个不同元素（不能混成一个）
    expect(wrapper.find('[data-test="plan-period-key"]').exists()).toBe(true);
  });

  it("免费档显示「无到期日」，不编假日期", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({
        plan_id: "free",
        plan_name: "免费版",
        monthly_reviews: 1,
        reviews_used: 1,
        reviews_remaining: 0,
        allow_team: false,
        allow_api_access: false,
        max_workspaces: 0,
        max_seats_per_workspace: 0,
        price_cents: 0,
        period_end: null,
        seats_purchased: null,
      }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const periodEnd = wrapper.find('[data-test="plan-period-end"]');
    expect(periodEnd.exists()).toBe(true);
    expect(periodEnd.text()).toContain("免费");
  });

  it("额度用尽时进度条必须是警示色（不能还是健康的蓝色）", async () => {
    // 取证：FREE_PROGRESS_BAR.backgroundColor = oklch(0.62 0.19 250) = --primary 蓝。
    // 100% 用尽的进度条看起来和「用了一半」一样，用户扫一眼不会警觉。
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({ plan_id: "free", reviews_used: 1, monthly_reviews: 1, reviews_remaining: 0 }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const bar = wrapper.find('[data-test="plan-progress-bar"]');
    expect(bar.exists()).toBe(true);
    // 用语义 token（bg-warning / bg-destructive），不是一次性颜色
    expect(bar.classes().some((c) => c === "bg-warning" || c === "bg-destructive")).toBe(true);
    expect(bar.classes()).not.toContain("bg-primary");
  });

  it("未用尽时进度条保持主色（不要全部变红，否则警示失去意义）", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({ reviews_used: 5, monthly_reviews: 10, reviews_remaining: 5 }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const bar = wrapper.find('[data-test="plan-progress-bar"]');
    expect(bar.classes()).toContain("bg-primary");
  });

  it("额度用尽时提供升级入口（现在只有一句话，没有任何可点的地方）", async () => {
    // 取证：页面上唯一可点元素是导航链接 + 一个空按钮（退出登录）。
    // 文案写着「升级套餐可立即继续」，但用户**没有任何办法升级**。
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({ plan_id: "free", reviews_used: 1, monthly_reviews: 1, reviews_remaining: 0 }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const hint = wrapper.find('[data-test="plan-upgrade-hint"]');
    expect(hint.exists()).toBe(true);
    // 引导里必须有一个可聚焦的按钮（点它滚到套餐对比区或给出开通方式）
    const action = hint.find("button, a");
    expect(action.exists()).toBe(true);
  });

  it("点击升级入口会滚动到套餐对比区（不能让用户自己找）", async () => {
    const scrollSpy = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy;

    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({ plan_id: "free", reviews_used: 1, monthly_reviews: 1, reviews_remaining: 0 }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    await wrapper.find('[data-test="plan-upgrade-hint"] button').trigger("click");

    expect(scrollSpy).toHaveBeenCalled();

    Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  it("加载中要显示加载态，不能是空白页", async () => {
    // 取证：LOADING_STATE.textLen = 8（只有「我的套餐」「可选套餐」两个标题），
    // hasLoading=false / hasSkeleton=0 / hasSpinner=0 —— 3 秒空白。
    let resolveUsage: (value: unknown) => void = () => {};
    vi.mocked(getBillingUsage).mockReturnValue(
      new Promise((resolve) => {
        resolveUsage = resolve;
      }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const loading = wrapper.find('[data-test="plan-loading"]');
    expect(loading.exists()).toBe(true);
    expect(loading.text()).toContain("加载");

    resolveUsage(usage());
    await flushPromises();
    expect(wrapper.find('[data-test="plan-loading"]').exists()).toBe(false);
  });

  it("usage 接口失败时仍展示套餐列表（plans 成功不该被连累）", async () => {
    // 取证：ERROR_STATE.planCardCount = 0 —— usage 500 导致 4 张套餐卡全消失，
    // 而 listBillingPlans 其实成功了。用户在最需要看套餐的时刻看不到套餐。
    vi.mocked(getBillingUsage).mockRejectedValue(new Error("usage 500"));
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="error-banner"]').exists()).toBe(true);
    // 关键：套餐列表仍在
    expect(wrapper.findAll('[data-test^="plan-card-"]').length).toBe(4);
    // 当前卡缺失是正常的（没有数据），但不能显示成「暂无套餐信息」骗人
    expect(wrapper.find('[data-test="plan-current"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plan-empty"]').exists()).toBe(false);
  });

  it("当前套餐卡必须能看出「比免费档多了什么」", async () => {
    // 用户最关心的决策信息：我在哪一档、多花 19 元买到什么。
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({ plan_id: "student", plan_name: "学生版", price_cents: 1900 }) as never,
    );
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const current = wrapper.find('[data-test="plan-current"]');
    // 月费必须显示（金额信息不能只在下面的对比卡里）
    expect(current.text()).toContain("19");
  });

  it("当前套餐卡不被标成「可选套餐」（它不在可选列表的语义里）", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    // 当前卡在对比区里应该有明确「当前」标记，且不可点（没有支付网关，点了也没用）
    const currentCard = wrapper.find('[data-test="plan-card-student"]');
    expect(currentCard.text()).toContain("当前");
  });

  it("模型用量分账：平台与自带模型分开显示，数字来自接口", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    const card = wrapper.find('[data-test="plan-model-usage"]');
    expect(card.exists()).toBe(true);
    expect(wrapper.get('[data-test="model-usage-platform"]').text()).toContain("12,000");
    expect(wrapper.get('[data-test="model-usage-platform"]').text()).toContain("3 个任务");
    expect(wrapper.get('[data-test="model-usage-byok"]').text()).toContain("4,000");
    expect(wrapper.get('[data-test="model-usage-byok"]').text()).toContain("1 个任务");
    // 平台占 75%，自带 25%
    expect(wrapper.get('[data-test="model-usage-platform-bar"]').attributes("style")).toContain(
      "75%",
    );
    expect(wrapper.get('[data-test="model-usage-byok-bar"]').attributes("style")).toContain("25%");
  });

  it("旧后端不返回 model_usage 时整块不渲染（不显示一排 0）", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage({ model_usage: null }) as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.find('[data-test="plan-model-usage"]').exists()).toBe(false);
  });

  it("导出账单：按当前周期请求 CSV 并触发浏览器下载", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);
    vi.mocked(exportBillingUsageCsv).mockResolvedValue(
      new Blob(["类型,周期"], { type: "text/csv" }) as never,
    );
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURL,
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const wrapper = mountView();
    await flushPromises();
    await wrapper.get('[data-test="export-usage-csv"]').trigger("click");
    await flushPromises();

    expect(exportBillingUsageCsv).toHaveBeenCalledWith("2026-10");
    expect(createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");

    click.mockRestore();
  });
  it("成本估算：显示合计、按模型明细与估算标记", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);
    vi.mocked(getBillingUsageCost).mockResolvedValue(modelCost() as never);

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.get("[data-test='cost-total']").text()).toContain("1.2503");
    expect(wrapper.get("[data-test='cost-row-deepseek-deepseek-chat']").text()).toContain(
      "1.1000",
    );
    expect(wrapper.get("[data-test='cost-row-openai-gpt-4o-mini']").text()).toContain(
      "按默认模型估",
    );
    expect(wrapper.get("[data-test='plan-model-cost']").text()).toContain("按比例估算");
  });

  it("未收录单价不能显示成 0", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);
    vi.mocked(getBillingUsageCost).mockResolvedValue(
      modelCost({
        total_cost: "0.000000",
        unpriced_tokens: 2000,
        models: [
          {
            provider: "custom",
            model: "my-private-model",
            is_byok: true,
            model_source: "task_snapshot",
            tasks: 1,
            prompt_tokens: 1000,
            completion_tokens: 1000,
            total_tokens: 2000,
            input_cost: null,
            output_cost: null,
            total_cost: null,
            input_price_per_mtok: null,
            output_price_per_mtok: null,
            priced: false,
            split_estimated: false,
          },
        ],
      }) as never,
    );

    const wrapper = mountView();
    await flushPromises();

    const row = wrapper.get("[data-test='cost-row-custom-my-private-model']");
    expect(row.text()).toContain("未收录单价");
    expect(wrapper.get("[data-test='cost-unpriced']").text()).toContain("2,000");
  });

  it("进度条采用 scaleX 且无 transition-all，升级按钮带聚焦轮廓兜底，导出 CSV 弹 toastSuccess，ErrorBanner 支持关闭复位", async () => {
    vi.mocked(getBillingUsage).mockRejectedValueOnce(new Error("用量临时故障"));
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    // ErrorBanner 无外层 v-if 阻断且 @dismiss 可清除
    const banner = wrapper.get('[data-test="error-banner"]');
    expect(banner.text()).toContain("用量临时故障");
    await banner.get("button").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="error-banner"]').exists()).toBe(false);

    // 用尽状态：检查 scaleX 进度条、focus:outline-solid 按钮与导出 CSV Toast
    vi.mocked(getBillingUsage).mockResolvedValue(
      usage({ plan_id: "free", reviews_used: 1, monthly_reviews: 2, reviews_remaining: 0 }) as never,
    );
    vi.mocked(exportBillingUsageCsv).mockResolvedValue(
      new Blob(["类型,周期"], { type: "text/csv" }) as never,
    );
    const createObjectURL = vi.fn(() => "blob:mock-2");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const wrapper2 = mountView();
    await flushPromises();

    const bar = wrapper2.get('[data-test="plan-progress-bar"]');
    expect(bar.classes()).not.toContain("transition-all");
    expect(bar.classes()).toContain("transition-transform");
    expect(bar.attributes("style")).toContain("scaleX(0.5)");
    expect(bar.attributes("style")).toContain("50%");

    const upgradeBtn = wrapper2.get('[data-test="plan-upgrade-action"]');
    expect(upgradeBtn.classes()).toContain("focus:outline-solid");
    expect(upgradeBtn.classes()).toContain("focus-visible:outline-solid");

    await wrapper2.get('[data-test="export-usage-csv"]').trigger("click");
    await flushPromises();
    expect(toastSuccess).toHaveBeenCalledWith("已导出用量账单 CSV");
    click.mockRestore();
  });

  it("高档套餐卡片显示「申请升级此套餐」并预填站内反馈弹窗（Wave 4）", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage({ plan_id: "student", plan_name: "学生版", price_cents: 1900 }) as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mount(PlanView, { attachTo: document.body });
    await flushPromises();

    // 免费版与当前学生版不应出现「申请升级此套餐」按钮，专业版/机构版应出现
    expect(wrapper.find('[data-test="plan-apply-upgrade-free"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plan-apply-upgrade-student"]').exists()).toBe(false);
    const proUpgradeBtn = wrapper.get('[data-test="plan-apply-upgrade-pro"]');
    await proUpgradeBtn.trigger("click");
    await flushPromises();

    const textarea = document.body.querySelector('[data-test="feedback-content"]') as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();
    expect(textarea?.value).toContain("专业版");
    wrapper.unmount();
  });
});

describe("PlanView 兑换码自助升级（Issue #167 Phase A）", () => {
  it("输入兑换码提交：调用核销、提示成功、清空输入并刷新套餐数据", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);
    vi.mocked(getBillingUsageCost).mockResolvedValue(null as never);
    vi.mocked(redeemBillingCode).mockResolvedValue({
      plan_id: "pro",
      plan_name: "专业版",
      period_start: "2026-12-10T00:00:00+00:00",
      period_end: "2027-01-09T00:00:00+00:00",
      duration_days: 30,
      source: "redeem",
    } as never);

    const wrapper = mountView();
    await flushPromises();

    const input = wrapper.get('[data-test="redeem-code-input"]');
    await input.setValue("VP-ABCD-EFGH-JKMN");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(redeemBillingCode).toHaveBeenCalledWith("VP-ABCD-EFGH-JKMN");
    expect(toastSuccess).toHaveBeenCalledWith("兑换成功：专业版 已生效");
    // 兑换成功会触发 load()，卡片随 loading 重建，必须重新取 DOM 再断言输入已清空
    expect((wrapper.get('[data-test="redeem-code-input"]').element as HTMLInputElement).value).toBe("");
    expect(wrapper.get('[data-test="redeem-code-success"]').text()).toContain("专业版");
    // 兑换后必须重新拉取套餐/用量，不能停在旧套餐上
    expect(getBillingUsage).toHaveBeenCalledTimes(2);
  });

  it("空兑换码不请求接口，提示先输入", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);

    const wrapper = mountView();
    await flushPromises();

    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(redeemBillingCode).not.toHaveBeenCalled();
    expect(wrapper.get('[data-test="redeem-code-error"]').text()).toContain("请输入兑换码");
  });

  it("核销失败展示后端 error message，且不清空已输入兑换码", async () => {
    vi.mocked(getBillingUsage).mockResolvedValue(usage() as never);
    vi.mocked(listBillingPlans).mockResolvedValue(PLANS as never);
    const failure = Object.assign(new Error("兑换码已被使用"), {
      code: "REDEMPTION_CODE_USED",
    });
    vi.mocked(redeemBillingCode).mockRejectedValue(failure as never);

    const wrapper = mountView();
    await flushPromises();

    const input = wrapper.get('[data-test="redeem-code-input"]');
    await input.setValue("VP-USED-CODE-0001");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(wrapper.get('[data-test="redeem-code-error"]').text()).toContain("兑换码已被使用");
    expect((input.element as HTMLInputElement).value).toBe("VP-USED-CODE-0001");
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
