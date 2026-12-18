/**
 * VeriPaper 前端国际化（i18n）一致性与漏翻扫描门禁脚本
 *
 * 检查项目：
 * 1. 中英文词典（src/i18n/messages/{zh-CN,en}/*.ts）嵌套键结构、数组长度、类型与 `{param}` 占位符 100% 一致；
 * 2. 词典文本中不存在未转义的裸 `@` 或 `|` 字符（防止 vue-i18n 消息解析异常）；
 * 3. 非 `src/i18n/`、非测试的前端 `.vue` 与 `.ts` 源码中不存在未治理的裸中文文案（支持块/行 `i18n-ignore` 显式声明，如语言切换器固有名 `"简体中文"` 与中文专用合规/CNKI模板分支）。
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_ROOT = path.resolve(__dirname, "..");
const SRC_ROOT = path.join(FRONTEND_ROOT, "src");
const MESSAGES_ROOT = path.join(SRC_ROOT, "i18n", "messages");

/** 使用 TypeScript 转译并求值单个词典 `.ts` 文件（纯数据导出，不含外部运行时副作用） */
function loadMessageModule(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const moduleObj = { exports: {} };
  const context = vm.createContext({
    module: moduleObj,
    exports: moduleObj.exports,
    require: () => ({}),
  });
  vm.runInContext(outputText, context, { filename: filePath });
  return moduleObj.exports.default ?? moduleObj.exports;
}

/** 提取 vue-i18n `{param}` 插值占位符集合（忽略字面量转义 `{'@'}` 等） */
function extractPlaceholders(text) {
  const stripped = text.replace(/\{'[^']*'\}/g, "");
  const matches = stripped.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.slice(1, -1)))).sort();
}

/** 检测未转义的 vue-i18n 保留字符（`@` 与 `|`） */
function findUnescapedSpecialChars(text) {
  const stripped = text.replace(/\{'[@{}|]'\}/g, "");
  const issues = [];
  if (stripped.includes("@")) issues.push("未转义 '@'");
  if (stripped.includes("|")) issues.push("未转义 '|'");
  return issues;
}

/** 递归校验 zh-CN 与 en 词典子树的结构、类型、占位符及转义符 */
function compareNodes(zhNode, enNode, keyPath, errors) {
  if (typeof zhNode !== typeof enNode) {
    errors.push(`类型不一致 [${keyPath}]: zh-CN=${typeof zhNode}, en=${typeof enNode}`);
    return;
  }
  if (Array.isArray(zhNode)) {
    if (!Array.isArray(enNode)) {
      errors.push(`类型不一致 [${keyPath}]: zh-CN 为数组, en 非数组`);
      return;
    }
    if (zhNode.length !== enNode.length) {
      errors.push(`数组长度不一致 [${keyPath}]: zh-CN=${zhNode.length}, en=${enNode.length}`);
      return;
    }
    for (let i = 0; i < zhNode.length; i += 1) {
      compareNodes(zhNode[i], enNode[i], `${keyPath}[${i}]`, errors);
    }
    return;
  }
  if (zhNode !== null && typeof zhNode === "object") {
    if (enNode === null || typeof enNode !== "object" || Array.isArray(enNode)) {
      errors.push(`结构不一致 [${keyPath}]: en 非普通对象`);
      return;
    }
    const zhKeys = Object.keys(zhNode);
    const enKeys = Object.keys(enNode);
    for (const k of zhKeys) {
      if (!(k in enNode)) {
        errors.push(`英文缺失键 [${keyPath}.${k}]`);
      } else {
        compareNodes(zhNode[k], enNode[k], `${keyPath}.${k}`, errors);
      }
    }
    for (const k of enKeys) {
      if (!(k in zhNode)) {
        errors.push(`英文多余键 [${keyPath}.${k}]`);
      }
    }
    return;
  }
  if (typeof zhNode === "string" && typeof enNode === "string") {
    const zhPh = extractPlaceholders(zhNode);
    const enPh = extractPlaceholders(enNode);
    if (zhPh.join(",") !== enPh.join(",")) {
      errors.push(
        `插值占位符不一致 [${keyPath}]: zh-CN={${zhPh.join(",")}}, en={${enPh.join(",")}}`,
      );
    }
    for (const issue of findUnescapedSpecialChars(zhNode)) {
      errors.push(`zh-CN 词条含 ${issue} [${keyPath}]: ${zhNode.slice(0, 60)}`);
    }
    for (const issue of findUnescapedSpecialChars(enNode)) {
      errors.push(`en 词条含 ${issue} [${keyPath}]: ${enNode.slice(0, 60)}`);
    }
  }
}

function checkDictionaries() {
  const errors = [];
  const domains = fs
    .readdirSync(path.join(MESSAGES_ROOT, "zh-CN"))
    .filter((name) => name.endsWith(".ts") && name !== "index.ts")
    .sort();

  for (const file of domains) {
    const zhPath = path.join(MESSAGES_ROOT, "zh-CN", file);
    const enPath = path.join(MESSAGES_ROOT, "en", file);
    if (!fs.existsSync(enPath)) {
      errors.push(`缺少英文词典文件: src/i18n/messages/en/${file}`);
      continue;
    }
    const zhData = loadMessageModule(zhPath);
    const enData = loadMessageModule(enPath);
    compareNodes(zhData, enData, file.replace(/\.ts$/, ""), errors);
  }
  return errors;
}

/** 递归收集需要漏翻扫描的前端源文件 */
function collectSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const rel = path.relative(SRC_ROOT, full).replace(/\\/g, "/");
      if (rel === "i18n" || rel.startsWith("i18n/") || rel === "test" || rel.startsWith("test/")) {
        continue;
      }
      collectSourceFiles(full, out);
    } else if (
      (entry.name.endsWith(".vue") || entry.name.endsWith(".ts")) &&
      !entry.name.endsWith(".test.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 在保留行号对齐的前提下剥离注释与显式 `i18n-ignore-start ... i18n-ignore-end` 区间，
 * 并检测残留裸中文汉字。
 */
function scanFileForBareCjk(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);

  // 第一遍：按原行号定位单行/块忽略标记
  const ignoreLine = new Set();
  let inIgnoreBlock = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes("i18n-ignore-start")) inIgnoreBlock = true;
    if (inIgnoreBlock || line.includes("i18n-ignore")) {
      ignoreLine.add(i);
    }
    if (line.includes("i18n-ignore-next-line") && i + 1 < lines.length) {
      ignoreLine.add(i + 1);
    }
    if (line.includes("i18n-ignore-end")) inIgnoreBlock = false;
  }

  // 第二遍：将注释内容替换为空格/换行，维持行号不变
  const stripped = raw
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, prefix) => prefix);

  const strippedLines = stripped.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < strippedLines.length; i += 1) {
    if (ignoreLine.has(i)) continue;
    const text = strippedLines[i];
    if (/[\u4e00-\u9fff]/.test(text)) {
      hits.push({
        file: path.relative(FRONTEND_ROOT, filePath).replace(/\\/g, "/"),
        line: i + 1,
        snippet: text.trim().slice(0, 120),
      });
    }
  }
  return hits;
}

function main() {
  const dictErrors = checkDictionaries();
  const sourceDirs = [
    path.join(SRC_ROOT, "App.vue"),
    path.join(SRC_ROOT, "layouts"),
    path.join(SRC_ROOT, "views"),
    path.join(SRC_ROOT, "components"),
    path.join(SRC_ROOT, "composables"),
    path.join(SRC_ROOT, "config"),
    path.join(SRC_ROOT, "stores"),
    path.join(SRC_ROOT, "utils"),
    path.join(SRC_ROOT, "lib"),
    path.join(SRC_ROOT, "api"),
    path.join(SRC_ROOT, "router"),
  ];

  const files = [];
  for (const target of sourceDirs) {
    if (!fs.existsSync(target)) continue;
    if (fs.statSync(target).isFile()) {
      files.push(target);
    } else {
      collectSourceFiles(target, files);
    }
  }

  const cjkHits = [];
  for (const file of files) {
    cjkHits.push(...scanFileForBareCjk(file));
  }

  if (dictErrors.length > 0) {
    console.error(`\n[i18n:check] 词典校验失败（${dictErrors.length} 项）：`);
    for (const err of dictErrors) {
      console.error(`  - ${err}`);
    }
  }

  if (cjkHits.length > 0) {
    console.error(`\n[i18n:check] 检测到未国际化的裸中文文案（${cjkHits.length} 处）：`);
    for (const hit of cjkHits) {
      console.error(`  - ${hit.file}:${hit.line} | ${hit.snippet}`);
    }
  }

  if (dictErrors.length > 0 || cjkHits.length > 0) {
    process.exit(1);
  }

  console.log("[i18n:check] 通过：中英文词典结构/占位符 100% 一致，且源码 0 处未治理裸中文残留。");
}

main();
