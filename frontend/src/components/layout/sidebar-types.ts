import type { Component } from "vue";

export interface SidebarNavItem {
  name: string;
  label: string;
  icon: Component;
  adminOnly?: boolean;
  /** 可选待办数字角标（如「任务」菜单的待处理数量） */
  badge?: number;
}

export interface SidebarNavGroup {
  label: string;
  icon: Component;
  items: SidebarNavItem[];
}
