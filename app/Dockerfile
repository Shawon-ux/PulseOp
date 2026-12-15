# syntax=docker/dockerfile:1.7

# ---- Stage 1: install production dependencies only ----
FROM node:22.12.0-alpine3.21 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# ---- Stage 2: minimal runtime ----
# Plain Alpine + only the node binary. Copying the binary (instead of deleting npm/yarn from the
# node image) matters: deleting files in a later layer does NOT shrink the image.
FROM alpine:3.21.0 AS runtime

ARG APP_VERSION=1.0.0
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown

LABEL org.opencontainers.image.title="pulseops" \
      org.opencontainers.image.description="Small observable web service (DevOps assessment)" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.source="https://github.com/Shawon-ux/PulseOp" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    PORT=8080 \
    LOG_LEVEL=info

# node is dynamically linked against musl + libstdc++/libgcc.
# apk versions are not pinned: the base image is pinned, and pinned apk versions break once Alpine drops them.
# hadolint ignore=DL3018
RUN apk add --no-cache libstdc++ libgcc \
 && addgroup -g 1000 -S node && adduser -u 1000 -S -G node -h /app -s /sbin/nologin node
COPY --from=deps /usr/local/bin/node /usr/local/bin/node

WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src

USER node
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health" || exit 1

# exec form: node is PID 1 and receives SIGTERM directly.
CMD ["node", "src/server.js"]
