/**
 * 统一耗时格式（Issue #200）。
 *
 * 瀑布图与节点详情此前各自实现「<1s 用 ms、≥1s 用 s」，同一列表里会出现
 * 「250ms」与「96.9s」并列，读起来像两套单位。统一规则：
 * - 一律以秒为主单位，不再输出 ms；
 * - <60s 保留 1 位小数（0.3s / 96.9s）；
 * - ≥60s 用「Xm Y.Ys」（1m 36.9s），避免 625.0s 这类难读值；
 * - 缺失/非法/负值返回 fallback（默认「—」），不臆造 0。
 */
export function formatDuration(ms: number | null | undefined, fallback = "—"): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return fallback;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${minutes}m ${rest.toFixed(1)}s`;
}
