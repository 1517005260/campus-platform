#!/usr/bin/env bash
# 仅用于已初始化的单机 test 环境。SSH 连接由临时 GitHub runner 在任务结束时回收。
set -euo pipefail
target="${DEPLOY_USER:?}@${DEPLOY_HOST:?}"
deadline="$(date -d "${TEST_SSH_EXPIRES_AT:?}" +%s)"
if (( $(date +%s) >= deadline )); then
  echo "::error::测试机授权已到期，请核对实例与部署密钥"
  exit 1
fi
echo "测试机 SSH 授权截止 ${TEST_SSH_EXPIRES_AT}"
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 -fNT -L 127.0.0.1:18080:127.0.0.1:8000 "$target"
password="$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes "$target" 'docker exec campus-test-common-api-1 printenv DEMO_PASSWORD')"
[[ -n "$password" && "$password" != *$'\n'* && "$password" != *$'\r'* ]] || exit 1
echo "::add-mask::$password"
printf 'TEST_DEMO_PASSWORD=%s\n' "$password" >> "${GITHUB_ENV:?}"
