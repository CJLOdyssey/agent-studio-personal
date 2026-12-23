# syntax=docker/dockerfile:1.7
# Reproducible container images for AgentStudio services.
# Base images are pinned by digest; build with:
#   docker build --target api --build-arg REVISION=<git-sha> -t agentstudio-api:<tag> .
# Runtime images are upgraded to the latest Alpine security patches at build time.
# Node runtime images drop npm/corepack and keep only the application dependencies.

ARG NODE_IMAGE=node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03

FROM ${NODE_IMAGE} AS node_base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NPM_CONFIG_UPDATE_NOTIFIER=false
RUN npm install --global pnpm@12.30.1 && npm cache clean --force
WORKDIR /workspace

FROM node_base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/tool-runner/package.json apps/tool-runner/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/platform/package.json packages/platform/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

FROM build AS api_build
RUN pnpm --filter @agentstudio/api deploy --prod /prod/api \
    && rm -rf /prod/api/src /prod/api/tsconfig.json /prod/api/tsconfig.build.json \
    && find /prod/api -name '*.map' -delete \
    && find /prod/api/node_modules/.pnpm -path '*/node_modules/@agentstudio/*/src' -type d -prune -exec rm -rf {} +

FROM ${NODE_IMAGE} AS node_runtime
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

FROM node_runtime AS api
ARG REVISION=unknown
ENV NODE_ENV=production \
    TMPDIR=/tmp
LABEL org.opencontainers.image.title="agentstudio-api" \
      org.opencontainers.image.source="https://github.com/CJLOdyssey/agent-studio-personal" \
      org.opencontainers.image.revision="${REVISION}"
WORKDIR /app
COPY --from=api_build --chown=node:node /prod/api /app
USER node
EXPOSE 8080
CMD ["node", "dist/main.js"]

FROM build AS worker_build
RUN pnpm --filter @agentstudio/worker deploy --prod /prod/worker \
    && rm -rf /prod/worker/src /prod/worker/tsconfig.json /prod/worker/tsconfig.build.json \
    && find /prod/worker -name '*.map' -delete \
    && find /prod/worker/node_modules/.pnpm -path '*/node_modules/@agentstudio/*/src' -type d -prune -exec rm -rf {} +

FROM node_runtime AS worker
ARG REVISION=unknown
ENV NODE_ENV=production \
    TMPDIR=/tmp
LABEL org.opencontainers.image.title="agentstudio-worker" \
      org.opencontainers.image.source="https://github.com/CJLOdyssey/agent-studio-personal" \
      org.opencontainers.image.revision="${REVISION}"
WORKDIR /app
COPY --from=worker_build --chown=node:node /prod/worker /app
USER node
CMD ["node", "dist/kb_worker.js"]

FROM build AS tool_runner_build
RUN pnpm --filter @agentstudio/tool-runner deploy --prod /prod/tool-runner \
    && rm -rf /prod/tool-runner/src /prod/tool-runner/tsconfig.json /prod/tool-runner/tsconfig.build.json \
    && find /prod/tool-runner -name '*.map' -delete \
    && find /prod/tool-runner/node_modules/.pnpm -path '*/node_modules/@agentstudio/*/src' -type d -prune -exec rm -rf {} +

FROM node_runtime AS tool_runner
ARG REVISION=unknown
ENV NODE_ENV=production \
    TMPDIR=/tmp
LABEL org.opencontainers.image.title="agentstudio-tool-runner" \
      org.opencontainers.image.source="https://github.com/CJLOdyssey/agent-studio-personal" \
      org.opencontainers.image.revision="${REVISION}"
WORKDIR /app
RUN mkdir -p /var/lib/agentstudio/tool-runner/state /var/lib/agentstudio/tool-runner/bundles \
    && chown -R node:node /var/lib/agentstudio
COPY --from=tool_runner_build --chown=node:node /prod/tool-runner /app
USER node
EXPOSE 9443
CMD ["node", "dist/main.js"]

FROM ${NGINX_IMAGE} AS web
ARG REVISION=unknown
LABEL org.opencontainers.image.title="agentstudio-web" \
      org.opencontainers.image.source="https://github.com/CJLOdyssey/agent-studio-personal" \
      org.opencontainers.image.revision="${REVISION}"
USER 0
# Unpin the base image's bundled module versions, remove unused dynamic modules,
# and upgrade nginx itself to the patched Alpine release.
RUN apk upgrade --no-cache \
    && sed -i -E '/^nginx-module-/d; s/^nginx=.*/nginx/' /etc/apk/world \
    && apk del --no-cache nginx-module-geoip nginx-module-image-filter nginx-module-njs nginx-module-xslt \
    && apk add --no-cache --upgrade nginx \
    && rm -rf /usr/share/nginx/html \
    && mkdir -p /usr/share/nginx/html \
    && cat > /etc/nginx/conf.d/default.conf <<'NGINX'
upstream agentstudio_api {
    server api:8080;
    keepalive 32;
}

server {
    listen 8080;
    server_name _;
    server_tokens off;

    root /usr/share/nginx/html;
    index index.html;

    client_max_body_size 500m;

    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=()" always;

    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml;

    location = /healthz {
        access_log off;
        default_type text/plain;
        return 200 'ok';
    }

    location /v1/ {
        proxy_pass http://agentstudio_api;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_request_buffering off;
        proxy_connect_timeout 10s;
        proxy_read_timeout 650s;
        proxy_send_timeout 650s;
    }

    location = /index.html {
        expires -1;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }

    location ~* \.(?:js|css|woff2?|png|jpg|jpeg|gif|svg|ico|webp)$ {
        expires 1y;
        access_log off;
        try_files $uri =404;
    }
}
NGINX
COPY --from=build --chown=101:101 /workspace/apps/web/dist /usr/share/nginx/html
USER 101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
