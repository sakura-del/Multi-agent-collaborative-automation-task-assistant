import { expect, test } from "@playwright/test";

import { apiBase, demoCreds } from "./support/env";
import { fetchAuthToken, seedAuthByApi } from "./support/auth";

// 抽取表 E2E（Issue #79）：新增列 / 点单元格开原文抽屉 / CSV 导出。
//
// 种子抽取表已含 extracted 单元格（含 passage 与定位），抽屉与导出直接复用它；
// 「新增列」在临时表上做——列一旦加入没有删除接口，不能反复污染种子表。
//
// 登录预算（Issue #79 红线）：demo 账号本 spec 只做 1 次 API 登录 + 1 次页面登录。

const API = apiBase();

interface ExtractionSummary {
  id: string;
  title: string;
}

interface ExtractionCell {
  source_type: "knowledge_doc" | "screening_record";
  source_id: string;
  column_key: string;
  status: string;
}

interface ExtractionDetail {
  id: string;
  columns: Array<{ key: string; label: string; prompt: string }>;
  sources: Array<{ source_type: string; source_id: string }>;
  cells: ExtractionCell[];
}

test("抽取表：新增列、可点单元格打开原文抽屉、导出 CSV（Issue #79）", async ({
  page,
  request,
}) => {
  const demo = demoCreds();
  const token = (await fetchAuthToken(request, demo.account, demo.password)).access_token;
  const headers = { Authorization: `Bearer ${token}` };

  // ===== 复用种子抽取表（含已抽取单元格） =====
  const listResp = await request.get(`${API}/extractions`, { headers });
  expect(listResp.ok()).toBeTruthy();
  const list = (await listResp.json()) as { items: ExtractionSummary[] };
  expect(list.items.length).toBeGreaterThan(0);

  // 列表里可能残留其他用例创建的临时表（它们没有提取结果），逐个检查后
  // 选第一张「含 extracted 单元格」的表（优先标题含 E2E 的种子表）。
  const ordered = [
    ...list.items.filter((item) => item.title.includes("E2E")),
    ...list.items.filter((item) => !item.title.includes("E2E")),
  ];
  let seeded: (typeof ordered)[number] | undefined;
  let seededDetail: ExtractionDetail | undefined;
  for (const candidate of ordered) {
    const detailResp = await request.get(`${API}/extractions/${candidate.id}`, { headers });
    if (!detailResp.ok()) continue;
    const detail = (await detailResp.json()) as ExtractionDetail;
    if (detail.cells.some((cell) => cell.status === "extracted")) {
      seeded = candidate;
      seededDetail = detail;
      break;
    }
  }
  expect(seeded, "隔离栈应包含已抽取单元格的抽取表").toBeTruthy();
  expect(seededDetail).toBeTruthy();
  const seededId = seeded!.id;

  // ===== 临时表：仅用于 UI 新增列，测试结束删除 =====
  // 种子表的 sources 是 screening_record（source_id 为 arXiv ID，非 UUID），
  // 不能直接回传给创建接口；这里现场上传一篇小文档，用 knowledge_doc 作为临时表来源。
  const docTitle = `E2E 抽取源 ${Date.now()}`;
  const docUpload = await request.post(`${API}/knowledge/documents`, {
    headers,
    multipart: {
      title: docTitle,
      file: {
        name: "e2e-extract.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(`# ${docTitle}\n\n用于验证抽取表新增列的临时文档。\n`),
      },
    },
  });
  expect(docUpload.ok(), `${docUpload.status()} ${await docUpload.text()}`).toBeTruthy();
  const doc = (await docUpload.json()) as { id: string };

  const tempResp = await request.post(`${API}/extractions`, {
    headers,
    data: {
      title: `E2E 抽取表 ${Date.now()}`,
      columns: [
        {
          key: "sample_size",
          label: "样本规模",
          prompt: "抽取论文使用的样本规模或数据集大小",
        },
      ],
      sources: [{ source_type: "knowledge_doc", source_id: doc.id }],
      auto_run: false,
    },
  });
  expect(tempResp.ok(), `${tempResp.status()} ${await tempResp.text()}`).toBeTruthy();
  const temp = (await tempResp.json()) as ExtractionDetail;

  try {
    // ===== ① 种子表：已抽取单元格 → 原文抽屉（原句 + 定位） =====
    await seedAuthByApi(page, request, demo.account, demo.password, `/extractions/${seededId}`);
    await expect(page.locator('[data-test="extraction-table"]')).toBeVisible({ timeout: 30_000 });

    const extractedCell = page.locator('[data-test^="cell-extracted-"]').first();
    await expect(extractedCell).toBeVisible();
    await extractedCell.scrollIntoViewIfNeeded();
    await extractedCell.click();
    const drawer = page.locator('[data-test="extraction-evidence-drawer"]');
    await expect(drawer).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-test="extraction-cell-passage"]')).not.toBeEmpty();
    await expect(page.locator('[data-test="extraction-drawer-value"]')).not.toBeEmpty();
    // 种子单元格来自题录/摘要（evidence_scope=abstract_only），没有行内 locator 时才不渲染定位标签；
    // 有 locator 的全文单元格必须显示「出处定位」。这里两者都允许，避免把数据边界当缺陷。
    const locatorLabel = page.locator('[data-test="extraction-cell-locator"]');
    if ((await locatorLabel.count()) > 0) {
      await expect(locatorLabel).toBeVisible();
    }
    await page.locator('[data-test="extraction-drawer-close"]').click();
    await expect(drawer).toHaveCount(0);

    // ===== ② CSV 导出：200 + text/csv + UTF-8 BOM（Issue #79 补盲） =====
    await page.locator('[data-test="extraction-export-csv"]').scrollIntoViewIfNeeded();
    const exportResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes(`/extractions/${seededId}/export`),
      { timeout: 30_000 },
    );
    await page.locator('[data-test="extraction-export-csv"]').click();
    const exportResponse = await exportResponsePromise;
    expect(exportResponse.status()).toBe(200);
    expect(exportResponse.headers()["content-type"] ?? "").toContain("text/csv");
    const csvBytes = await exportResponse.body();
    expect(csvBytes.length).toBeGreaterThan(0);
    const disposition = exportResponse.headers()["content-disposition"] ?? "";
    expect(disposition).toContain("attachment");
    // BOM 用 Node 侧原始响应校验：浏览器通道会把 text/csv 当文本解码并吞掉 UTF-8 BOM，
    // 在 Chromium 的 response.body() 上断言 BOM 会假红（服务端已由后端单测锁定）。
    const direct = await request.get(`${API}/extractions/${seededId}/export`, { headers });
    expect(direct.status()).toBe(200);
    const directBytes = await direct.body();
    expect(directBytes.subarray(0, 3).toString("hex")).toBe("efbbbf"); // UTF-8 BOM 防 Excel 乱码

    // ===== ③ 临时表：UI 新增列 → 表头出现新列 =====
    await page.goto(`/extractions/${temp.id}`, { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-test="extraction-table"]')).toBeVisible({ timeout: 30_000 });

    await page.locator('[data-test="extraction-add-col-toggle"]').click();
    await expect(page.locator('[data-test="extraction-add-col-form"]')).toBeVisible();
    await page.locator('[data-test="new-col-label"]').fill("E2E 新增列");
    await page.locator('[data-test="new-col-prompt"]').fill("提取端到端测试用字段");
    await page.locator('[data-test="new-col-submit"]').click();
    await expect(
      page
        .locator('[data-test="extraction-table"] thead th')
        .filter({ hasText: "E2E 新增列" }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await request.delete(`${API}/extractions/${temp.id}`, { headers });
    await request.delete(`${API}/knowledge/documents/${doc.id}`, { headers });
  }
});

