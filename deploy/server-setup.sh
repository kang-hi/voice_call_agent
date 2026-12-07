#!/usr/bin/env bash
# 한국 리전 리눅스 서버(Ubuntu 24.04, 예: AWS Lightsail 서울)에 예약 에이전트를 설치한다.
#   - Node 22 설치, 저장소 내려받기, 의존성 설치
#   - systemd 서비스(voice-agent)로 상시 실행 + 실패 시 재시작
#   - Caddy로 HTTPS 자동 인증서 (도메인이 없으면 <공인IP>.sslip.io 사용)
#
# 쓰는 법 (서버에서, root 권한):
#   curl -fsSL https://raw.githubusercontent.com/kang-hi/voice_call_agent/main/deploy/server-setup.sh | sudo bash
#   그다음 /etc/voice-agent.env 에 키를 넣고: sudo systemctl restart voice-agent
#
# 왜 한국 서버인가: 한국AI통신은 국외 IP에서 보내는 문자를 막는다(overseas_ip_blocked).
set -euo pipefail

REPO="${REPO:-https://github.com/kang-hi/voice_call_agent.git}"
APP_DIR=/opt/voice-agent
DATA_DIR=/var/lib/voice-agent
ENV_FILE=/etc/voice-agent.env

export DEBIAN_FRONTEND=noninteractive

# 메모리 512MB 서버는 패키지 설치 중 메모리 부족으로 죽는다 → 스왑 1GB를 먼저 만든다
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

dpkg --configure -a || true
apt-get update -y
apt-get install -y ca-certificates curl gnupg git debian-keyring debian-archive-keyring apt-transport-https

# Node 22 (NodeSource)
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

# Caddy (공식 저장소)
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

# 실행 계정·폴더
id voiceagent >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin voiceagent
mkdir -p "$DATA_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone --depth 1 "$REPO" "$APP_DIR"
fi
(cd "$APP_DIR" && npm ci --omit=dev)
chown -R voiceagent:voiceagent "$APP_DIR" "$DATA_DIR"

# 공개 주소: 도메인이 없으면 공인 IP로 sslip.io 이름을 만든다 (1.2.3.4 → 1-2-3-4.sslip.io)
PUBLIC_IP="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
HOST="${HOST:-${PUBLIC_IP//./-}.sslip.io}"

# 환경변수 파일 (키는 사람이 직접 넣는다 — 이미 있으면 건드리지 않음)
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
KOREAAITEL_API_KEY=
KOREAAITEL_ACCOUNT_ID=
KOREAAITEL_WEBHOOK_SIGNING_SECRET=
ADMIN_PASSWORD=
VOICE_MODE=keypad
EOF
fi
# 서버가 정하는 값은 항상 맞춰 둔다
sed -i '/^PUBLIC_URL=/d;/^DATA_DIR=/d;/^PORT=/d' "$ENV_FILE"
printf 'PUBLIC_URL=https://%s\nDATA_DIR=%s\nPORT=3000\n' "$HOST" "$DATA_DIR" >> "$ENV_FILE"
chown root:voiceagent "$ENV_FILE"
chmod 640 "$ENV_FILE"

cat > /etc/systemd/system/voice-agent.service <<EOF
[Unit]
Description=Korea AI Telecom reservation agent
After=network-online.target
Wants=network-online.target

[Service]
User=voiceagent
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/node src/index.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/caddy/Caddyfile <<EOF
$HOST {
  reverse_proxy 127.0.0.1:3000
}
EOF

systemctl daemon-reload
systemctl enable voice-agent caddy
systemctl restart caddy
systemctl restart voice-agent || true

echo
echo "설치 끝. 공개 주소: https://$HOST"
echo "다음: sudo nano $ENV_FILE 에 키를 넣고 → sudo systemctl restart voice-agent"
