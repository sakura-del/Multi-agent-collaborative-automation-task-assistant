/**
 * 构建期注入的版本号与提交 SHA（Issue #139 / #199）。
 *
 * `vite.config.ts` 的 `define` 会在构建/测试时替换 `__APP_VERSION__` 与
 * `__APP_COMMIT_SHA__`（版本读 `package.json`，SHA 取 Cloudflare Pages /
 * GitHub Actions 的提交变量，本地回退 `dev`）。公开页脚与登录后侧栏共用
 * 同一个格式，便于用户反馈问题时说明「看到的是哪个版本」。
 */
const APP_VERSION = typeof __APP_VERSION__ === "undefined" ? "dev" : __APP_VERSION__;
const APP_COMMIT_SHA = typeof __APP_COMMIT_SHA__ === "undefined" ? "dev" : __APP_COMMIT_SHA__;

/** 形如 `v0.7.1 · 55b9a42`。 */
export const APP_VERSION_LABEL = `v${APP_VERSION} · ${APP_COMMIT_SHA}`;
