#!/bin/bash
# Setup CommuteNG deployment on a Docker-capable Linux host.
#
# NOTE: The original AWS EC2 instance was retired and the production host is
# currently undecided. This script is now a GENERIC booster for any host that
# has Docker + git. Run as the deploy user (e.g. ubuntu) on the target host.
set -e

DEPLOY_DIR="/home/$(whoami)/commute-ng"

echo "=== Setting up CommuteNG deployment ==="

# Install Docker (if not already installed)
if ! command -v docker &> /dev/null; then
    echo "--- Installing Docker ---"
    sudo apt-get update
    sudo apt-get install -y docker.io docker-compose-plugin
    sudo usermod -aG docker "$(whoami)"
    echo "Docker installed. You may need to log out and back in for group changes."
fi

# Create deploy directory
mkdir -p "$DEPLOY_DIR"
cd "$DEPLOY_DIR"

# Clone the backend repo (docker-compose.prod.yml ships with it)
if [ ! -d "commute-ng-backend" ]; then
    echo "--- Cloning backend ---"
    git clone https://github.com/ch1m3z13/commute-ng-backend.git
fi

# Copy docker-compose.prod.yml from backend repo
cp commute-ng-backend/docker-compose.prod.yml docker-compose.yml

# Create backend .env file (prompt for values)
if [ ! -f "commute-ng-backend/.env" ]; then
    echo "--- Creating backend .env ---"
    cat > commute-ng-backend/.env <<'ENVEOF'
# Production environment variables
# Fill in the values below

SUPABASE_DATABASE_URL=postgresql://commuteng:CHANGE_ME@postgres:5432/commute_ng
JWT_SECRET=CHANGE_ME_TO_A_STRONG_SECRET
PORT=3001
NODE_ENV=production
FRONTEND_BASE_URL=http://YOUR_PUBLIC_HOST

# Outbound email via our own SMTP engine (src/services/emailService.ts).
# Point at an SMTP transport you control (Postfix / provider relay) and
# configure SPF/DKIM/DMARC so donotreply@ lands in inboxes.
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
SMTP_FROM=donotreply@commuteng.com

# PostgreSQL (must match docker-compose.prod.yml)
POSTGRES_PASSWORD=commuteng_prod
ENVEOF
    echo ""
    echo "⚠️  Created .env template. Edit commute-ng-backend/.env with your actual values."
fi

# Initial build and start
echo "--- Building and starting containers ---"
docker compose down 2>/dev/null || true
docker compose build --no-cache
docker compose up -d

# Wait for health
echo "--- Waiting for services ---"
sleep 15
docker compose ps

echo ""
echo "=== Setup complete ==="
echo "Backend: http://YOUR_PUBLIC_HOST:3001"
echo "Frontend: http://YOUR_PUBLIC_HOST"
echo ""
echo "Next steps:"
echo "1. Edit commute-ng-backend/.env with your actual secrets"
echo "2. Run: docker compose down && docker compose up -d"
echo "3. Open ports 80 and 3001 in your host firewall / security group"
