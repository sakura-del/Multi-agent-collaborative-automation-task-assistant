import { api } from "./client";
import type { ManuscriptReviewFocus, ManuscriptReviewReport } from "./types";

/** 草稿预审请求参数（与后端 multipart 表单一一对应）。 */
export interface ManuscriptReviewOptions {
  verifyReferences?: boolean;
  focus?: ManuscriptReviewFocus;
}

const REVIEW_TIMEOUT_MS = 180_000;

function buildFormData(file: File, options: ManuscriptReviewOptions): FormData {
  const form = new FormData();
  form.append("file", file);
  form.append("verify_references", String(options.verifyReferences ?? true));
  form.append("focus", options.focus ?? "general");
  return form;
}

function filenameFromDisposition(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // 非法编码时回退普通 filename
    }
  }
  const plainMatch = /filename="([^"]+)"/i.exec(header);
  return plainMatch?.[1] ?? null;
}

/** 上传草稿做智能预审，返回结构化审稿报告。 */
export async function reviewManuscript(
  file: File,
  options: ManuscriptReviewOptions = {},
): Promise<ManuscriptReviewReport> {
  const response = await api.post<ManuscriptReviewReport>("/manuscript/review", buildFormData(file, options), {
    timeout: REVIEW_TIMEOUT_MS,
  });
  return response.data;
}

/** 把已拿到的审稿报告导出为 Markdown 修改清单（后端只渲染，不重跑预审）。 */
export async function exportManuscriptReviewMarkdown(
  report: ManuscriptReviewReport,
  filename = "manuscript.md",
): Promise<{ blob: Blob; filename: string }> {
  const response = await api.post(
    "/manuscript/review/export",
    { report, filename },
    {
      responseType: "blob",
      timeout: 60_000,
    },
  );
  const disposition = response.headers["content-disposition"] as string | undefined;
  return {
    blob: response.data as Blob,
    filename: filenameFromDisposition(disposition) ?? "manuscript-review.md",
  };
}
