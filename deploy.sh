#!/usr/bin/env bash
# 在小米 Note 3 的 Debian 上一键部署波点音乐 MCP。
# 用法：把整个 bodian-mcp 目录拷到手机上，cd 进去后执行： bash deploy.sh
set -euo pipefail

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
log()  { echo -e "${GREEN}[✓]${NC} $*"; }
warn() { echo -e "${YELLOW}[!]${NC} $*"; }
err()  { echo -e "${RED}[✗]${NC} $*"; exit 1; }

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
DATA_DIR="${BODIAN_DATA_DIR:-$HOME/.bodian-mcp}"
NODE_MAJOR_MIN=24

echo "======================================================"
echo " 波点音乐 MCP 部署 (目标: Debian / aarch64 手机)"
echo " 项目目录: $APP_DIR"
echo "======================================================"

# ---------- 1. 架构与系统检查 ----------
ARCH="$(uname -m)"
log "系统架构: $ARCH"
case "$ARCH" in
  aarch64|arm64) NODE_ARCH="arm64" ;;
  x86_64)        NODE_ARCH="x64" ;;
  armv7l|armhf)  err "检测到 32 位 ARM，Node 24 无官方 armv7l 构建，请改用 64 位 Debian。" ;;
  *)             warn "未知架构 $ARCH，尝试 x64 官方包"; NODE_ARCH="x64" ;;
esac

if [ -f /etc/os-release ]; then
  . /etc/os-release
  log "系统: ${PRETTY_NAME:-Debian}"
fi

# ---------- 2. Node.js 检查/安装 ----------
need_node=0
if command -v node >/dev/null 2>&1; then
  cur_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  log "当前 Node: $(node -v) (major=$cur_major)"
  if [ "$cur_major" -lt "$NODE_MAJOR_MIN" ]; then need_node=1; fi
else
  warn "未检测到 Node.js"
  need_node=1
fi

if [ "$need_node" -eq 1 ]; then
  log "安装 Node.js ${NODE_MAJOR_MIN} (linux-${NODE_ARCH}) ..."
  NODE_VERSION="$(curl -fsSL https://nodejs.org/dist/latest-v24.x/ | grep -oE 'node-v24\.[0-9]+\.[0-9]+' | head -1)"
  [ -n "$NODE_VERSION" ] || err "无法解析 Node 24 版本号，请检查网络。"
  TARBALL="${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
  INSTALL_DIR="/opt/node24"
  if [ ! -x "${INSTALL_DIR}/bin/node" ]; then
    sudo mkdir -p "$INSTALL_DIR"
    curl -fsSL "https://nodejs.org/dist/latest-v24.x/${TARBALL}" -o "/tmp/${TARBALL}" \
      || err "下载 Node 失败"
    sudo tar -xJf "/tmp/${TARBALL}" -C "$INSTALL_DIR" --strip-components=1
    rm -f "/tmp/${TARBALL}"
  fi
  export PATH="${INSTALL_DIR}/bin:${PATH}"
  echo 'export PATH="/opt/node24/bin:$PATH"' > "$HOME/.bashrc_node24"
  grep -q 'bashrc_node24' "$HOME/.bashrc" 2>/dev/null || echo 'source "$HOME/.bashrc_node24"' >> "$HOME/.bashrc"
  log "Node 安装完成: $(node -v)"
fi

node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge "$NODE_MAJOR_MIN" ] || err "Node 版本仍低于 24，实际: $(node -v)"

# ---------- 3. 安装依赖 ----------
log "安装 npm 依赖 ..."
cd "$APP_DIR"
npm install --omit=dev --no-audit --no-fund

# ---------- 4. 生成 systemd 服务（可选） ----------
SERVICE_FILE="/etc/systemd/system/bodian-mcp.service"
if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
  warn "生成 systemd 服务需要 root；如无 sudo 可跳过，用手动方式启动。"
  if sudo -n true 2>/dev/null; then
    sudo tee "$SERVICE_FILE" >/dev/null <<EOF
[Unit]
Description=Bodian Music MCP Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$(whoami)
WorkingDirectory=${APP_DIR}
Environment=PATH=/opt/node24/bin:/usr/local/bin:/usr/bin:/bin
Environment=BODIAN_HOST=0.0.0.0
Environment=BODIAN_PORT=3117
Environment=BODIAN_DATA_DIR=${DATA_DIR}
ExecStart=$(command -v node) ${APP_DIR}/src/index.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
    sudo systemctl daemon-reload
    sudo systemctl enable --now bodian-mcp.service
    log "systemd 服务已启用并启动"
    log "查看状态: sudo systemctl status bodian-mcp"
  else
    warn "无免密 sudo，跳过 systemd。请手动启动（见下方说明）。"
  fi
else
  warn "未检测到 systemd，使用手动启动方式。"
fi

# ---------- 5. 完成 ----------
IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo ""
log "部署完成！"
echo "  启动命令: BODIAN_HOST=0.0.0.0 BODIAN_PORT=3117 node ${APP_DIR}/src/index.js"
echo "  局域网地址: http://${IP:-<手机IP>}:3117/mcp"
echo "  健康检查:   http://${IP:-<手机IP>}:3117/health"
echo "  数据目录:   ${DATA_DIR}"
echo ""
warn "播放接口仅限中国大陆网络；首次使用需扫码登录："
echo "  调用 bodian_login_qr_key -> bodian_login_qr_create -> bodian_login_qr_check"
warn "如需鉴权，启动前设置 BODIAN_API_KEY=你的密钥，客户端在 header 传 x-api-key。"
