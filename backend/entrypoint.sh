#!/bin/sh
set -eu

# 启动前执行数据库迁移（自包含：compose up 即完成 schema 就绪，无需人工步骤）。
# 迁移失败则不启动应用，避免在错误 schema 上服务。
alembic upgrade head

# Issue #172：允许通过容器 command 覆盖默认启动命令。
# - 未传 command（backend）→ 默认起 uvicorn Web 服务；
# - worker 容器传 `python -m app.worker` → 只消费持久任务队列。
# 以非 root 用户运行；uploads/artifacts 目录在镜像内已创建并授权。
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

exec uvicorn app.main:app --host 0.0.0.0 --port 8000
