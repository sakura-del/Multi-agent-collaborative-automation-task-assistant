/**
 * 前端构建产物 CSP 合规门禁（Issue #228）
 *
 * 生产站（Cloudflare Pages `public/_headers`）的 Content-Security-Policy 刻意禁止
 * `script-src 'unsafe-eval'`。如果依赖（如未启用 JIT AST 模式的 vue-i18n）在运行时调用
 * `new Function(...)` 或 `eval(...)`，会导致全站路由视图抛出 EvalError 并呈现白屏。
 *
 * 本脚本在 `npm run build` 后执行：
 * 1. 校验 `public/_headers` 存在 `Content-Security-Policy` 且 `script-src` 不含 `'unsafe-eval'`；
 * 2. 扫描 `dist/assets/*.js`，禁止任何产物包含 `new Function(` 或 `eval(`；
 * 3. 扫描 `dist/index.html` 引用的入口与 modulepreload chunk，禁止调用 `Function(`。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(FRONTEND_ROOT, "dist");
const ASSETS_DIR = path.join(DIST_DIR, "assets");
const HEADERS_PATH = path.join(FRONTEND_ROOT, "public", "_headers");
const INDEX_HTML_PATH = path.join(DIST_DIR, "index.html");

const FORBIDDEN_GLOBAL_PATTERNS = [
  { name: "new Function(...)", regex: /\bnew\s+Function\s*\(/g },
  { name: "eval(...)", regex: /(?<![a-zA-Z0-9_$.])eval\s*\(/g },
];

const FORBIDDEN_ENTRY_PATTERNS = [
  { name: "Function(...)", regex: /(?<![a-zA-Z0-9_$.])Function\s*\(/g },
];

function extractEntryAssets(indexHtml) {
  const assets = new Set();
  const attrRegex = /(?:src|href)=["']\/(assets\/[^"']+\.js)["']/g;
  let match;
  while ((match = attrRegex.exec(indexHtml)) !== null) {
    assets.add(path.basename(match[1]));
  }
  return assets;
}

function scanChunk(filePath, patterns) {
  const content = fs.readFileSync(filePath, "utf8");
  const hits = [];
  for (const { name, regex } of patterns) {
    regex.lastIndex = 0;
    const match = regex.exec(content);
    if (match) {
      const start = Math.max(0, match.index - 24);
      const end = Math.min(content.length, match.index + match[0].length + 36);
      hits.push(`${name}: ${content.slice(start, end)}`);
    }
  }
  return hits;
}

function main() {
  if (!fs.existsSync(HEADERS_PATH)) {
    console.error(`[check-csp-bundle] 缺少 ${HEADERS_PATH}`);
    process.exit(1);
  }
  const headersContent = fs.readFileSync(HEADERS_PATH, "utf8");
  const cspMatch = headersContent.match(/^\s*Content-Security-Policy:\s*(.+)$/m);
  if (!cspMatch) {
    console.error("[check-csp-bundle] public/_headers 未定义 Content-Security-Policy");
    process.exit(1);
  }
  const csp = cspMatch[1].trim();
  if (csp.includes("'unsafe-eval'")) {
    console.error("[check-csp-bundle] public/_headers 不得放行 'unsafe-eval'");
    process.exit(1);
  }

  if (!fs.existsSync(ASSETS_DIR) || !fs.existsSync(INDEX_HTML_PATH)) {
    console.error("[check-csp-bundle] 找不到构建产物 dist/，请先执行 vite build");
    process.exit(1);
  }

  const indexHtml = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  const entryAssets = extractEntryAssets(indexHtml);
  const jsFiles = fs
    .readdirSync(ASSETS_DIR)
    .filter((file) => file.endsWith(".js"))
    .sort();

  const violations = [];
  for (const file of jsFiles) {
    const filePath = path.join(ASSETS_DIR, file);
    const patterns = entryAssets.has(file)
      ? [...FORBIDDEN_GLOBAL_PATTERNS, ...FORBIDDEN_ENTRY_PATTERNS]
      : FORBIDDEN_GLOBAL_PATTERNS;
    const hits = scanChunk(filePath, patterns);
    for (const hit of hits) {
      violations.push(`dist/assets/${file} -> ${hit}`);
    }
  }

  if (violations.length > 0) {
    console.error(
      `[check-csp-bundle] 检测到违反严格 CSP（无 'unsafe-eval'）的动态代码求值：\n  - ${violations.join("\n  - ")}`,
    );
    process.exit(1);
  }

  console.log(
    `[check-csp-bundle] 通过：${jsFiles.length} 个 JS 产物（含 ${entryAssets.size} 个首屏入口 chunk）均无 new Function/eval，符合严格 CSP。`,
  );
}

main();
