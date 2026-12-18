import { createApp } from "vue";
import { createPinia } from "pinia";

import App from "./App.vue";
import "./assets/main.css";
import { setUnauthorizedHandler } from "./api/client";
import { initTheme } from "./composables/useTheme";
import { initUmami, initUtmAttribution } from "./api/growth";
import { i18n, initLocale } from "./i18n";
import { installErrorReporting } from "./lib/error-reporter";
import router from "./router";
import { useAuthStore } from "./stores/auth";

// 应用入口：初始化主题、语言、推广归因、可选统计探针、全局异常上报、Pinia + 路由；刷新失败时统一登出并回到登录页
initTheme();
initLocale();
initUtmAttribution();
initUmami();
const app = createApp(App);
const pinia = createPinia();

installErrorReporting(app);
app.use(pinia);
app.use(i18n);
app.use(router);

setUnauthorizedHandler(() => {
  useAuthStore(pinia).logout();
  void router.push({ name: "login" });
});

app.mount("#app");
