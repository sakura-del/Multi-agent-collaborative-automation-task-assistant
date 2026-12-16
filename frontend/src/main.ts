import { createApp } from "vue";
import { createPinia } from "pinia";

import App from "./App.vue";
import "./assets/main.css";
import "./assets/glisse-tokens.css";
import { setUnauthorizedHandler } from "./api/client";
import { initTheme } from "./composables/useTheme";
import { initUmami, initUtmAttribution } from "./api/growth";
import { installErrorReporting } from "./lib/error-reporter";
import { installLiquidGlassAutoObserver } from "./lib/liquid-glass";
import router from "./router";
import { useAuthStore } from "./stores/auth";

// 应用入口：初始化主题、推广归因、可选统计探针、全局异常上报、Pinia + 路由；刷新失败时统一登出并回到登录页
initTheme();
initUtmAttribution();
initUmami();
const app = createApp(App);
const pinia = createPinia();

installErrorReporting(app);
app.use(pinia);
app.use(router);

setUnauthorizedHandler(() => {
  useAuthStore(pinia).logout();
  void router.push({ name: "login" });
});

app.mount("#app");
// 启动 Glisse 水晶框体光学边缘与斯涅尔折射自动接管器（jsdom 测试环境安全静默跳过）
installLiquidGlassAutoObserver();
