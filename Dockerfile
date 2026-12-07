FROM node:22-slim AS builder

WORKDIR /app

# bcrypt 5.x may fall back to a node-pre-gyp source build when no prebuilt
# binary matches; Debian slim keeps the glibc prebuilds available and this
# toolchain covers the fallback.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# Registry flakiness on constrained links aborts `npm ci` with ECONNRESET;
# retry with long backoff instead of failing a deploy on a transient drop.
ENV NPM_CONFIG_FETCH_RETRIES=6 \
    NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=20000 \
    NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000 \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

# Copy package files first for better layer caching
COPY package*.json ./
RUN npm ci

# Copy source and build
COPY . .
# The SPA build is staged into ./public by scripts/stage-frontend.sh. Create it
# so the image also builds in API-only mode.
RUN mkdir -p public
RUN npm run build

# --- Production stage ---
FROM node:22-slim AS production

WORKDIR /app

# Create non-root user
RUN groupadd -g 1001 appgroup && \
    useradd -m -u 1001 -g appgroup -s /usr/sbin/nologin appuser

# Reuse the builder's node_modules (already compiled for this base image) and
# drop dev dependencies there, rather than compiling bcrypt a second time.
COPY package*.json ./
COPY --from=builder /app/node_modules ./node_modules
RUN npm prune --omit=dev && npm cache clean --force

# Copy built assets from builder
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public

# Set permissions
RUN chown -R appuser:appgroup /app

USER appuser

# Documentation only — the port actually bound comes from
# X_ZOHO_CATALYST_LISTEN_PORT (AppSail) or PORT (local/compose).
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const p=process.env.X_ZOHO_CATALYST_LISTEN_PORT||process.env.PORT||3001;fetch('http://127.0.0.1:'+p+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
