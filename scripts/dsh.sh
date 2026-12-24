#!/usr/bin/env bash
# 仓库内独立的 DSH CLI 和配置，避免改动用户的桌面版及全局 Node.js。
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="$root/dsh"
export DSH_HOME="$dir/home"
profile="${DSH_PROFILE:-headless}"
cli="$dir/node_modules/.bin/dsh"
umask 077
mkdir -p "$dir/workspace"
# DSH 会自行解析工作目录内的 .env。隔离对话工作区，不加载平台部署变量。
cd "$dir/workspace"
export PATH="$dir/node_modules/.bin:$PATH"
version="$(node -p 'require(process.argv[1]).engines.dsh' "$root/plugins/dsh-campus/package.json")"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "engines.dsh 必须是精确的版本号" >&2
  exit 1
fi
verify_version() {
  if [[ ! -x "$dir/node_modules/.bin/node" || ! -x "$cli" || "$("$cli" --version)" != "$version" ]]; then
    echo "需要 DSH ${version}，请执行 scripts/dsh.sh install" >&2
    exit 1
  fi
}

if [[ "${1:-}" == install ]]; then
  platform="$(node -p 'process.platform + "-" + process.arch')"
  npm --prefix "$dir" install --ignore-scripts --no-audit --no-fund --save-exact \
    "node-$platform@24.22.3" "pnpm@10.28.2"
  npm --prefix "$dir" install --ignore-scripts --no-audit --no-fund --save-exact "@deepseek-ai/dsh@$version"
  verify_version
  "$cli" --profile "$profile" --dump-config >/dev/null
  "$cli" plugin --profile "$profile" add "$root/plugins/dsh-campus" --offline --ignore-scripts
  "$cli" --profile "$profile" --dump-config | grep -F 'dsh-campus'
  exit
fi

verify_version
if [[ "${1:-}" == smoke ]]; then
  # 通过已安装的组合包执行，只测校园网关，无需模型密钥。
  "$cli" --profile "$profile" --dump-config | grep -Fx -- '- id: dsh-campus'
  exec node "$DSH_HOME/profiles/$profile/node_modules/dsh-campus/smoke.js"
fi
# 只传递模型配置，避免把数据库和服务间密钥带入宿主。显式环境变量优先。
exec node --input-type=module -e '
  import { readFileSync, existsSync } from "node:fs"
  import { parseEnv } from "node:util"
  import { pathToFileURL } from "node:url"
  const [, root, cli, ...args] = process.argv
  for (const file of [".env", ".env.example"]) {
    if (!existsSync(root + "/" + file)) continue
    const env = parseEnv(readFileSync(root + "/" + file, "utf8"))
    for (const key of ["DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL"]) {
      if (env[key]) process.env[key] ??= env[key]
    }
  }
  process.argv = [process.execPath, cli, ...args]
  const { runCli } = await import(pathToFileURL(cli))
  await runCli()
' "$root" "$cli" --profile "$profile" "$@"
