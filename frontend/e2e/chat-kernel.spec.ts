import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { apiBase, demoCreds } from "./support/env";
import { fetchAuthToken, seedAuthByApi } from "./support/auth";

/**
 * 会话内核 E2E（Issue #8 P0 收尾，2026-11-19）。
 *
 * 覆盖两条线，职责分离：
 *
 * 1. **真实链路**（1 例）：FAB → 输入 → Enter → SSE 200 → 流式 → 完成 → 刷新恢复。
 *    这一例证明前后端契约真的通（平台模型、消息落库、重连加载）。
 * 2. **流式状态机**（3 例）：用 `page.route` 拦截 SSE，返回确定性的
 *    多 delta 帧，验证「流式中 / 完成 / 停止 / 分支」四种 UI 终态。
 *
 * 为什么状态机要打桩：平台模型有 429 与数十秒延迟，真实链路的时序无法断言
 * 「停止按钮何时出现」；桩响应让状态断言零抖动，且**不消耗 token**。
 * 真实链路单独跑一次，两者互补而不是互相替代。
 *
 * 稳定等待原则（针对 CDP 曾僵死）：
 * - 只用 web-first 断言（`toBeVisible` / `toHaveCount` / `expect.poll`），
 *   不用固定 sleep 等结果；
 * - 每条断言都有显式超时上限，失败信息能定位到具体 data-test；
 * - 登录单独做了限流重试（auth_login 默认 10 次/分钟）。
 */

const API = apiBase();
/** 会话标题取首条消息前 40 字（后端行为），用它做清理标记 */
const MARKER = "[E2E-chat]";
// 允许 query（工具开启时是 /stream?tools=1）
const STREAM_RE = /\/api\/v1\/conversations\/[^/]+\/messages\/[^/]+\/stream(?:\?|$)/;
const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/sample.txt");

/** 复用 API JWT 登录（避免反复走密码表单与触发移动抽屉）。 */
async function login(page: Page, request: APIRequestContext): Promise<void> {
  const { account, password } = demoCreds();
  await seedAuthByApi(page, request, account, password, "/tasks");
}

/** 清理本 spec 残留会话（用例失败也不会污染目标库）。 */
async function cleanup(request: APIRequestContext): Promise<void> {
  const { account, password } = demoCreds();
  let token = "";
  try {
    token = (await fetchAuthToken(request, account, password)).access_token;
  } catch {
    return;
  }
  const headers = { Authorization: `Bearer ${token}` };
  const listResp = await request.get(`${API}/conversations`, { headers });
  if (!listResp.ok()) {
    return;
  }
  const conversations = (await listResp.json()) as { id: string; title: string }[];
  for (const conversation of conversations) {
    if (conversation.title.startsWith(MARKER)) {
      await request.delete(`${API}/conversations/${conversation.id}`, { headers });
    }
  }
}

async function openChat(page: Page): Promise<void> {
  await expect(page.locator('[data-test="chat-fab"]')).toBeVisible({ timeout: 30_000 });
  await page.locator('[data-test="chat-fab"]').click();
  await expect(page.locator('[data-test="chat-shell"]')).toBeVisible();
}

/** 新建会话（先展开会话列表，点「新会话」后列表自动收起）。 */
async function newConversation(page: Page): Promise<void> {
  await page.locator('[data-test="chat-toggle-list"]').click();
  await expect(page.locator('[data-test="chat-conversation-list"]')).toBeVisible();
  await page.locator('[data-test="chat-new-conversation"]').click();
  await expect(page.locator('[data-test="chat-conversation-list"]')).toBeHidden();
}

async function send(page: Page, text: string): Promise<void> {
  const input = page.locator('[data-test="chat-input"]');
  await expect(input).toBeVisible();
  await input.fill(text);
  // BePromptInput 的 submitOnEnter：Enter 直提交，Shift+Enter 换行
  await input.press("Enter");
}

/** 等待所有流式结束：停止按钮与流式光标都消失（比等某个文字更稳）。 */
async function waitStreamingSettled(page: Page, stopTimeoutMs = 180_000): Promise<void> {
  await expect(page.locator('[data-test="chat-stop"]')).toHaveCount(0, { timeout: stopTimeoutMs });
  await expect(page.locator('[data-test="chat-streaming-cursor"]')).toHaveCount(0, {
    timeout: 60_000,
  });
}

function sseBody(chunks: string[]): string {
  const frame = (event: string, data: unknown) =>
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    frame("start", { message_id: "stub" }),
    ...chunks.map((text) => frame("delta", { text })),
    frame("done", { message_id: "stub" }),
  ].join("");
}

test.describe("会话内核：真实链路", () => {
  // 平台模型单轮 5~40s；加上刷新恢复，留足余量
  test.setTimeout(300_000);
  test.describe.configure({ retries: 1 });

  test.beforeAll(async ({ request }) => {
    await cleanup(request);
  });
  test.afterAll(async ({ request }) => {
    await cleanup(request);
  });

  test("FAB → 输入 → SSE → 完成 → 刷新后历史恢复", async ({ page, request }) => {
    // 真实链路要调平台模型（有 429/延迟）。没有可用模型的测试环境
    // （如本地隔离栈）默认跳过；需要时显式 E2E_REAL_LLM=1。
    test.skip(!process.env.E2E_REAL_LLM, "需平台模型可用：设 E2E_REAL_LLM=1 开启");

    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await login(page, request);
    await page.goto("/tasks");
    await openChat(page);
    await newConversation(page);

    const prompt = `${MARKER} 用两句话说明检索增强生成（RAG）的核心思想`;
    // 先挂响应监听再发送：SSE 响应头到达即 resolve（不等正文）
    const sseResponse = page.waitForResponse(
      (response) => STREAM_RE.test(response.url()) && response.request().method() === "GET",
      { timeout: 120_000 }
    );
    await send(page, prompt);

    // 契约 ①：SSE 真的建立（状态码 + 事件流类型）
    const response = await sseResponse;
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"] ?? "").toContain("text/event-stream");

    // 契约 ②：用户消息立即上屏，且走的是既有 data-test
    const userBubble = page.locator('[data-test="chat-message-user"]');
    await expect(userBubble).toHaveCount(1);
    await expect(page.locator('[data-test="chat-body-user"]')).toContainText("RAG");

    // 契约 ③：流式结束后进入完成态——停止按钮/光标消失，助手正文非空
    await waitStreamingSettled(page);
    const assistantBodies = page.locator('[data-test="chat-body-assistant"]');
    await expect(assistantBodies).toHaveCount(1, { timeout: 60_000 });
    await expect
      .poll(async () => (await assistantBodies.first().innerText()).trim().length, {
        timeout: 60_000,
      })
      .toBeGreaterThan(10);

    // 完成态不应残留错误条
    await expect(page.locator('[data-test="chat-error"]')).toHaveCount(0);
    await expect(page.locator('[data-test="chat-message-error"]')).toHaveCount(0);

    // 契约 ④：刷新后历史会话恢复（store 挂载 → 拉列表 → 打开最近会话）
    await page.reload();
    await expect(page.locator('[data-test="chat-shell"]')).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => {
        const body = page.locator('[data-test="chat-body-assistant"]').first();
        if ((await body.count()) === 0) return 0;
        return (await body.innerText()).trim().length;
      }, { timeout: 60_000 })
      .toBeGreaterThan(10);
    await expect(page.locator('[data-test="chat-body-user"]')).toContainText("RAG");

    expect(pageErrors).toEqual([]);
  });
});

test.describe("会话内核：流式状态机（SSE 桩）", () => {
  test.setTimeout(120_000);

  test.beforeAll(async ({ request }) => {
    await cleanup(request);
  });
  test.afterAll(async ({ request }) => {
    await cleanup(request);
  });

  /** 拦截 SSE：可延迟（模拟慢速生成）、可每次调用返回不同正文（分支区分）。 */
  async function stubStream(
    page: Page,
    options: { delayMs?: number; bodies: string[] }
  ): Promise<void> {
    let call = 0;
    await page.route(STREAM_RE, async (route) => {
      const body = options.bodies[Math.min(call, options.bodies.length - 1)] ?? "";
      call += 1;
      if (options.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      }
      try {
        await route.fulfill({
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
          },
          body,
        });
      } catch {
        // 客户端已 abort（「停止」用例的正常路径），fulfill 会抛错
      }
    });
  }

  test("持久化 full 形态不影响普通页布局（回归）", async ({ page, request }) => {
    // 复现线上事故：访问过 /chat 后 localStorage 留下 full，回 /tasks 时
    // 聊天壳变成 w-full 的 flex 子项，把任务页挤成竖排。
    await page.addInitScript(() => {
      localStorage.setItem("vp:chat:variant", "full");
      localStorage.setItem("vp:chat:open", "1");
    });

    await login(page, request);

    const shell = page.locator('[data-test="chat-shell"]');
    await expect(shell).toBeVisible({ timeout: 30_000 });
    // full 是 static/flex；floating/dock 必须是 fixed 浮层
    await expect
      .poll(async () => shell.evaluate((element) => getComputedStyle(element).position))
      .toBe("fixed");
    const vw = page.viewportSize()?.width ?? 1280;
    const box = await shell.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(Math.min(380, vw - 24));

    // 主内容区仍有正常宽度（没有被挤成一条竖线）
    const mainBox = await page.locator("main").boundingBox();
    expect(mainBox?.width ?? 0).toBeGreaterThan(300);

    // 用户实际路径：点「停靠到右侧」放大 → 仍必须是 fixed 浮层，不挤占主内容
    await page.locator('[data-test="chat-variant-toggle"]').click();
    await expect
      .poll(async () => shell.evaluate((element) => getComputedStyle(element).position))
      .toBe("fixed");
    const dockBox = await shell.boundingBox();
    if (vw < 768) {
      expect(dockBox?.width ?? 0).toBeGreaterThanOrEqual(vw - 2);
    } else {
      expect(dockBox?.width ?? 0).toBeGreaterThanOrEqual(438);
      expect(dockBox?.width ?? 0).toBeLessThanOrEqual(442);
    }
    const mainAfterDock = await page.locator("main").boundingBox();
    expect(mainAfterDock?.width ?? 0).toBeGreaterThan(300);
  });

  test("多 delta 流式 → 完成态；Markdown/KaTeX/Mermaid 均渲染", async ({ page, request }) => {
    await stubStream(page, {
      delayMs: 1_500,
      bodies: [
        sseBody([
          "## 桩响应\n\n第一段结论。\n\n",
          "行内公式 $E=mc^2$ 应渲染为 KaTeX。\n\n",
          "```mermaid\ngraph TD\n  A[检索] --> B[生成]\n```\n",
        ]),
      ],
    });

    await login(page, request);
    await openChat(page);
    await newConversation(page);
    await send(page, `${MARKER} 渲染检查`);

    // 流式中：停止按钮与光标都在（桩延迟 1.5s，足够稳定观察）
    await expect(page.locator('[data-test="chat-stop"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-test="chat-streaming-cursor"]')).toBeVisible();

    await waitStreamingSettled(page);

    const assistant = page.locator('[data-test="chat-body-assistant"]');
    await expect(assistant).toHaveCount(1);
    await expect(assistant).toContainText("第一段结论");
    // Markdown 标题 / KaTeX 公式 / Mermaid SVG 三个渲染器都要真的产出节点
    await expect(assistant.locator("h2")).toBeVisible();
    await expect(assistant.locator(".katex")).toBeVisible();
    await expect(assistant.locator(".mermaid-figure svg")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-test="chat-message-user"]')).toHaveCount(1);
  });

  test("停止生成 → interrupted 徽章 + 停止按钮消失", async ({ page, request }) => {
    await stubStream(page, {
      // 延迟足够长，确保「停止」在流式期间被点击
      delayMs: 15_000,
      bodies: [sseBody(["这段内容不应该完整出现"])],
    });

    await login(page, request);
    await openChat(page);
    await newConversation(page);
    await send(page, `${MARKER} 长回答，用来测试停止`);

    await expect(page.locator('[data-test="chat-stop"]')).toBeVisible({ timeout: 15_000 });
    await page.locator('[data-test="chat-stop"]').click();

    // 流式立即收尾：徽章 + 停止按钮消失 + 光标消失
    await expect(page.locator('[data-test="chat-message-assistant"]')).toContainText("已中断", {
      timeout: 20_000,
    });
    await expect(page.locator('[data-test="chat-stop"]')).toHaveCount(0);
    await expect(page.locator('[data-test="chat-streaming-cursor"]')).toHaveCount(0);
    await expect(page.locator('[data-test="chat-message-error"]')).toHaveCount(0);
  });

  test("文档附件：上传知识库 → 随消息发送并落库", async ({ page, request }) => {
    await stubStream(page, { bodies: [sseBody(["收到附件，已准备好用它建综述。"])] });

    await login(page, request);
    await openChat(page);
    await newConversation(page);

    // 上传：走知识库管线（解析/分块/索引），完成后出现附件 chip
    await page.locator('[data-test="chat-file-input"]').setInputFiles(FIXTURE);
    const chip = page.locator('[data-test="chat-attachment-chip"]');
    await expect(chip).toBeVisible({ timeout: 90_000 });
    await expect(chip).toContainText("sample");

    // 发送请求必须带上 document_id（后端据此校验归属并落 attachments JSON）
    const requestPromise = page.waitForRequest(
      (req) => req.method() === "POST" && req.url().includes("/messages"),
      { timeout: 30_000 },
    );
    await send(page, `${MARKER} 用这篇文档建综述`);
    const postReq = await requestPromise;
    const body = postReq.postDataJSON() as {
      attachments?: { document_id?: string; title?: string }[];
    };
    expect(body.attachments?.length).toBe(1);
    expect(body.attachments?.[0]?.document_id).toMatch(/[0-9a-f-]{36}/);

    await waitStreamingSettled(page);
    // 用户气泡展示附件标题；助手正常完成
    await expect(page.locator('[data-test="chat-attachments"]')).toContainText("sample");
    await expect(page.locator('[data-test="chat-body-assistant"]')).toContainText("收到附件");
  });

  test("编辑重发产生分支 → 切换回上一分支看到原回答，且支持 ConfirmBar 删除会话", async ({
    page,
    request,
  }) => {
    await stubStream(page, {
      bodies: [sseBody(["第一版回答：保留旧分支。"]), sseBody(["第二版回答：新分支。"])],
    });

    await login(page, request);
    await openChat(page);
    await newConversation(page);

    const firstPrompt = `${MARKER} 原始问题`;
    await send(page, firstPrompt);
    await waitStreamingSettled(page);
    await expect(page.locator('[data-test="chat-body-assistant"]')).toContainText("第一版回答");

    // 编辑重发：触屏常显 / 桌面悬停显示工具条 → 编辑 → 改内容 → 重发
    const userMessage = page.locator('[data-test="chat-message-user"]');
    await userMessage.hover();
    await page.locator('[data-test="chat-edit"]').first().click();
    await page.locator('[data-test="chat-edit-input"]').fill(`${MARKER} 修改后的问题`);
    await page.locator('[data-test="chat-edit-submit"]').click();

    await waitStreamingSettled(page);
    await expect(page.locator('[data-test="chat-body-assistant"]')).toContainText("第二版回答");
    await expect(page.locator('[data-test="chat-body-user"]')).toContainText("修改后的问题");

    // 两个分支：2/2（新分支）→ 切到 1/2 必须能看到旧分支的**助手回答**
    const branchCount = page.locator('[data-test="chat-branch-count"]');
    await expect(branchCount).toHaveText("2/2", { timeout: 15_000 });
    await page.locator('[data-test="chat-branch-prev"]').first().click();

    await expect(page.locator('[data-test="chat-body-user"]')).toContainText("原始问题");
    await expect(page.locator('[data-test="chat-body-assistant"]')).toContainText("第一版回答");
    await expect(branchCount).toHaveText("1/2");

    // 删除会话改用 5 秒 Undo Toast：点删除立即隐藏 → 点「撤回」恢复 → 再删等待 5 秒后落库
    await page.locator('[data-test="chat-toggle-list"]').click();
    const listBox = page.locator('[data-test="chat-conversation-list"]');
    await expect(listBox).toBeVisible();
    const targetItem = listBox.locator("li").filter({ hasText: MARKER }).first();
    await expect(targetItem).toBeVisible();
    const countBefore = await listBox.locator("li").filter({ hasText: MARKER }).count();

    await targetItem.locator('[data-test="chat-delete-btn"]').click();
    await expect
      .poll(async () => listBox.locator("li").filter({ hasText: MARKER }).count(), {
        timeout: 5_000,
      })
      .toBe(countBefore - 1);

    await page.getByRole("button", { name: "撤回" }).click();
    await expect
      .poll(async () => listBox.locator("li").filter({ hasText: MARKER }).count(), {
        timeout: 5_000,
      })
      .toBe(countBefore);

    await listBox.locator("li").filter({ hasText: MARKER }).first().locator('[data-test="chat-delete-btn"]').click();
    await page.waitForTimeout(5_500);
    await expect
      .poll(async () => listBox.locator("li").filter({ hasText: MARKER }).count(), {
        timeout: 15_000,
      })
      .toBe(countBefore - 1);
  });
});


test.describe("会话内核：工具调用（真实模型）", () => {
  test.setTimeout(300_000);
  test.describe.configure({ retries: 1 });

  test.beforeAll(async ({ request }) => {
    await cleanup(request);
  });
  test.afterAll(async ({ request }) => {
    await cleanup(request);
  });

  test("只读工具自动执行 → 继续生成回答", async ({ page, request }) => {
    test.skip(!process.env.E2E_REAL_LLM, "需平台模型可用：设 E2E_REAL_LLM=1 开启");

    await login(page, request);
    await openChat(page);
    await newConversation(page);

    // 前端开启工具时必须把 tools=1 带到流式请求上
    const streamRequest = page.waitForRequest(
      (request) => request.url().includes("/stream") && request.url().includes("tools=1"),
      { timeout: 30_000 }
    );
    await send(page, `${MARKER} 请调用 get_quota 工具查询我的套餐剩余篇数，再告诉我结果`);
    await streamRequest;

    const timeline = page.locator('[data-test="chat-tool-timeline"]');
    await expect(timeline).toBeVisible({ timeout: 120_000 });
    await expect(timeline).toContainText("查询配额");
    // 时间线默认折叠：点开后才能看到每一步（阅读体验与信息密度兼顾）
    await timeline.locator("summary").click();
    await expect(page.locator('[data-test="chat-tool-step"]').first()).toBeVisible();
    await waitStreamingSettled(page);

    const assistant = page.locator('[data-test="chat-body-assistant"]');
    await expect(assistant).toHaveCount(1);
    await expect
      .poll(async () => (await assistant.innerText()).trim().length, { timeout: 60_000 })
      .toBeGreaterThan(5);
    await expect(page.locator('[data-test="chat-error"]')).toHaveCount(0);
  });

  test("写工具先出确认卡 → 确认后创建任务", async ({ page, request }) => {
    test.skip(!process.env.E2E_REAL_LLM, "需平台模型可用：设 E2E_REAL_LLM=1 开启");

    await login(page, request);
    await openChat(page);
    await newConversation(page);

    await send(
      page,
      `${MARKER} 请调用 create_task 工具，创建主题为「多智能体协作综述」的综述任务，` +
        "关键词用「多智能体」「任务编排」"
    );

    const approval = page.locator('[data-test="chat-tool-approval"]');
    await expect(approval).toBeVisible({ timeout: 150_000 });
    await expect(approval).toContainText("创建文献综述任务");

    // 多步连续写操作（P3 核心）：确认后前端必须发起 resume=1 的续跑请求。
    // ⚠️ waitForRequest 必须在点击**前**注册：确认接口一返回前端就发起续跑，
    // 先点击再注册会漏接请求导致假超时（实测 2026-11-20）。
    const resumeRequest = page.waitForRequest(
      (request) => request.url().includes("/stream") && request.url().includes("resume=1"),
      { timeout: 120_000 }
    );
    await page.locator('[data-test="chat-tool-approve"]').click();
    await resumeRequest;

    // 续跑后模型会顺势提议下一步写操作（如确认规划）——第一张卡消失后
    // 可能立刻出现新卡，不能用 toHaveCount(0) 断言「卡没了」。
    // 循环处理后续卡：最多 3 张，全部取消收口（拒绝路径同时被覆盖）。
    for (let round = 0; round < 3; round += 1) {
      const card = page.locator('[data-test="chat-tool-approval"]');
      const appeared = await card
        .waitFor({ state: "visible", timeout: 30_000 })
        .then(() => true)
        .catch(() => false);
      if (!appeared) break;
      await page.locator('[data-test="chat-tool-reject"]').click();
      await expect(card).toHaveCount(0, { timeout: 30_000 });
    }
    // wait_seconds 长轮询最多 180s + 模型续答，收口窗口放大到 6 分钟
    await waitStreamingSettled(page, 360_000);

    // 确认执行的结果摘要保留在正文里（追加语义，不被续跑覆盖）
    await expect(page.locator('[data-test="chat-body-assistant"]')).toContainText(
      "已创建综述任务",
      { timeout: 60_000 }
    );
    const timeline = page.locator('[data-test="chat-tool-timeline"]');
    await expect(timeline).toBeVisible();
    await timeline.locator("summary").click();
    await expect(page.locator('[data-test="chat-tool-step"]').first()).toBeVisible();
    await expect(page.locator('[data-test="chat-error"]')).toHaveCount(0);
  });
});

test.describe("会话列表：可见性与跨路由收起（issue #77）", () => {
  test.beforeAll(async ({ request }) => {
    await cleanup(request);
  });
  test.afterAll(async ({ request }) => {
    await cleanup(request);
  });

  test("962px 桌面与移动端列表完整可见、删除入口常显，跨路由收起浮窗", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const isMobile = test.info().project.name === "mobile-chrome";
    await login(page, request);
    // 会话列表需要至少一条会话才有删除入口（空列表只有「说一句开始吧」占位）。
    // 用带 MARKER 的标题建一条，afterAll 的 cleanup 会兜底清理。
    {
      const { account, password } = demoCreds();
      const token = (await fetchAuthToken(request, account, password)).access_token;
      await request.post(`${API}/conversations`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { title: `${MARKER} issue77 列表` },
      });
    }
    await page.setViewportSize(
      isMobile ? { width: 393, height: 851 } : { width: 962, height: 800 },
    );
    // 固定 floating 形态 + 展开态，复现 issue #77 描述的遮挡场景
    await page.evaluate(() => {
      localStorage.setItem("vp:chat:variant", "floating");
      localStorage.setItem("vp:chat:open", "1");
    });
    await page.reload({ waitUntil: "domcontentloaded" });

    const shell = page.locator('[data-test="chat-shell"]');
    await expect(shell).toBeVisible({ timeout: 30_000 });
    await page.locator('[data-test="chat-toggle-list"]').click();

    const list = page.locator('[data-test="chat-conversation-list"]');
    await expect(list).toBeVisible();
    const ul = list.locator("ul");
    await expect(ul.locator("li").first()).toBeVisible({ timeout: 15_000 });

    // 列表容器完整落在视口内（旧实现被 192px 限高容器裁切）
    const box = await list.boundingBox();
    expect(box).not.toBeNull();
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);

    // 列表自身可滚动而不是被裁切
    const ulMetrics = await ul.evaluate((el) => ({
      overflowY: getComputedStyle(el).overflowY,
      clientHeight: el.clientHeight,
    }));
    expect(["auto", "scroll"]).toContain(ulMetrics.overflowY);
    expect(ulMetrics.clientHeight).toBeGreaterThan(0);

    // 删除入口常显（旧实现 sm:opacity-0 仅 hover 可见）
    const deleteButton = ul.locator("li").first().getByRole("button", { name: "删除会话" });
    await expect(deleteButton).toBeVisible();
    expect(
      await deleteButton.evaluate((el) => Number(getComputedStyle(el).opacity)),
    ).toBeGreaterThan(0);

    // 浮窗开着时跨路由（点任务行进入详情）：应自动收起，不遮挡下一个页面。
    // 移动端浮窗会覆盖整行，跨路由路径由桌面视口 + ChatShell 单测覆盖。
    if (!isMobile) {
      // 点标题单元格（左侧）而不是整行中心：整行中心可能被右下角浮窗覆盖，
      // 点击仍会冒泡到行上的 @click 处理器。
      await page.locator('[data-test="task-title-main"]').first().click();
      await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}/);
      await expect(page.locator('[data-test="chat-shell"]')).toHaveCount(0);
      await expect(page.locator('[data-test="chat-conversation-list"]')).toHaveCount(0);
    }
  });
});
