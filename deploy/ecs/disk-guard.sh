#!/usr/bin/env bash
# VeriPaper 磁盘护栏（2026-11-16，2026-11-27 升级：高水位收紧 + 构建缓存硬上限）
#
# 背景：云盘 40G，一次部署会产生约 1.9GB 悬空层 + 构建缓存；2026-11-27 实测白天
# 连续部署 10 余次即涨至 83%（仅靠每日 04:40 一次 + until=24h 拦不住）。
#
# 原则：**只删可再生成的东西**。
#   - 不删数据卷（pgdata/redisdata/uploads/artifacts/model_cache）
#   - 不删 /opt/veripaper/backup（数据库备份要人工确认）
#   - 不删 .env、证书、仓库文件
#   - 只用 `docker image prune -f`（或严格带时间过滤）保留 `veripaper-backend:latest`
#     和 `veripaper-backend:rollback`，确保随时可回滚
#
# 由 veripaper-disk-guard.timer 每 2 小时触发（*-*-* 00/2:15:00）。

set -uo pipefail

LOG_FILE=/var/log/veripaper-disk-guard.log
exec >>"${LOG_FILE}" 2>&1

before=$(df --output=pcent / | tail -1 | tr -dc '0-9')
echo "=== $(date -Is) start (disk ${before}%) ==="

# ① 悬空镜像（无 tag 的中间层/被覆盖的旧 latest 层）：没有任何回滚价值，每次必清。
docker image prune -f || true

# ② 构建缓存硬上限：日常清掉 24h 以上缓存并限制总缓存 <= 1.5GB（防止一天内多次构建撑爆）
docker builder prune -af --filter until=24h || true
docker builder prune -af --max-used-space 1500MB || true

# ③ 超过 7 天未被任何容器使用的闲置镜像（旧版依赖镜像等；近期 rollback 仍可保留）。
docker image prune -a -f --filter until=168h || true

# ④ 系统日志与 apt 缓存
journalctl --vacuum-size=100M || true
apt-get clean || true

# ⑤ 高水位应急收紧（使用率 >= 75% 即与 watchdog 橙色预警线对齐）
current=$(df --output=pcent / | tail -1 | tr -dc '0-9')
log_limit_bytes=104857600  # 日常 100MB
if [ "${current:-0}" -ge 75 ]; then
    echo "high watermark detected (${current}% >= 75%), tightening caches"
    docker builder prune -af --max-used-space 500MB --min-free-space 12GB || true
    docker image prune -a -f --filter until=24h || true
    journalctl --vacuum-size=50M || true
    log_limit_bytes=52428800  # 高水位收紧至 50MB
fi

# ⑥ 容器日志兜底：若存在未接入 daemon/compose log rotation 的临时容器，超阈值即截断。
for file in /var/lib/docker/containers/*/*-json.log; do
    [ -f "${file}" ] || continue
    size=$(stat -c %s "${file}")
    if [ "${size}" -gt "${log_limit_bytes}" ]; then
        echo "truncate ${file} (${size} bytes)"
        truncate -s 0 "${file}"
    fi
done

after=$(df --output=pcent / | tail -1 | tr -dc '0-9')
echo "=== $(date -Is) done (disk ${after}%) ==="

# 护栏自己的日志也不能无限涨：超过 10MB 仅保留最近 2000 行，既控体积又保留历史轨迹
if [ -f "${LOG_FILE}" ] && [ "$(stat -c %s "${LOG_FILE}")" -gt 10485760 ]; then
    tail -n 2000 "${LOG_FILE}" > "${LOG_FILE}.tmp" && mv "${LOG_FILE}.tmp" "${LOG_FILE}" || true
fi
