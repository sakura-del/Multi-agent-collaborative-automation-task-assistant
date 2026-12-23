import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

// 构建期注入应用版本与提交 SHA（Issue #139）：
// - 版本号直接读 frontend/package.json，release-please 发版时与其余文件同步更新；
// - 提交 SHA 优先取 Cloudflare Pages / GitHub Actions 注入的环境变量，本地回退 "dev"。
const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf-8"),
) as { version: string };
const commitSha = (
  process.env.CF_PAGES_COMMIT_SHA ??
  process.env.GITHUB_SHA ??
  ""
).slice(0, 7) || "dev";

// Vite 配置：开发服务器 + 后端 API 代理 + 单元测试
// 支持通过 VITE_PROXY_TARGET 切换本地代理目标（默认本地 8000，联调时可设为 https://<api-host>）
const apiProxyTarget = process.env.VITE_PROXY_TARGET?.trim() || "http://localhost:8000";

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT_SHA__: JSON.stringify(commitSha),
    // 启用 vue-i18n JIT AST 解释器，禁止运行时通过 new Function() 动态编译文案，
    // 确保在 Cloudflare Pages 严格 CSP（public/_headers 不含 'unsafe-eval'）下不触发 EvalError 白屏（Issue #228）。
    __INTLIFY_JIT_COMPILATION__: true,
    __INTLIFY_DROP_MESSAGE_COMPILER__: false,
  },
  // Tailwind v4 用 Vite 插件（不再需要 postcss.config / tailwind.config）
  // ALTCHA 是原生自定义元素（web component），不声明的话 Vue 每个环境都会报
  // 「Failed to resolve component: altcha-widget」
  plugins: [
    vue({
      template: {
        compilerOptions: { isCustomElement: (tag) => tag === "altcha-widget" },
      },
    }),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "happy-dom",
    setupFiles: ["./src/test/setup.ts"],
    clearMocks: true,
    // 只跑单元测试；Playwright 规格（e2e/*.spec.ts）由 `npm run test:e2e` 负责
    include: ["src/**/*.test.ts"],
  },
  server: {
    // 开发服务器端口，与后端 CORS allow_origins 保持一致
    port: 5173,
    host: true,
    proxy: {
      // 所有 /api/v1 请求（含 SSE 流式与 WebSocket）转发到后端
      "/api": {
        target: apiProxyTarget,
        changeOrigin: true,
        ws: true,
        secure: true,
      },
    },
  },
  build: {
    // 构建产物输出到 dist/，Nginx 容器会挂载此目录
    outDir: "dist",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (
            id.includes("vue-router") ||
            id.includes("vue-i18n") ||
            id.includes("@intlify/") ||
            id.includes("pinia") ||
            id.includes("/vue/") ||
            id.includes("@vue/")
          ) {
            return "vendor-vue";
          }
          if (id.includes("lucide-vue-next")) {
            return "vendor-icons";
          }
          if (id.includes("reka-ui") || id.includes("clsx") || id.includes("tailwind-merge") || id.includes("class-variance-authority")) {
            return "vendor-ui";
          }
          if (id.includes("motion-v") || id.includes("framer-motion")) {
            return "vendor-motion";
          }
        },
      },
    },
  },
});
