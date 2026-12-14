# syntax=docker/dockerfile:1
# Match the Node version required by the pinned upstream workspace.
ARG NODE_VERSION=26.14.0
FROM node:${NODE_VERSION}-bookworm AS build
WORKDIR /src

# overlay.ts creates a detached worktree from this Git repository. The host's
# submodule .git file points outside the submodule and cannot be copied here.
COPY overlay/manifest.json overlay/
RUN git init --quiet upstream/t3code \
    && git -C upstream/t3code fetch --depth=1 https://github.com/pingdotgg/t3code.git \
       "$(node -p "require('./overlay/manifest.json').upstreamCommit")"

COPY package.json ./
COPY scripts/ scripts/
COPY overlay/ overlay/
COPY packages/ packages/
COPY assets/ assets/
RUN node scripts/overlay.ts apply --no-install \
    && cp overlay/lock/pnpm-lock.yaml .build/t3code/pnpm-lock.yaml

WORKDIR /src/.build/t3code
RUN npm install --global "$(node -p "require('./package.json').packageManager")" \
    && pnpm install --frozen-lockfile
# Use the workspace's locked Vite+ CLI. The t3 build also builds and embeds the web client.
RUN pnpm exec vp run --filter t3 build
# Package the locked dependencies, including workspace packages, for the server only.
# Mobile, desktop and test patches do not apply to this subset.
RUN pnpm --config.inject-workspace-packages=true --config.allow-unused-patches=true \
    --filter t3 deploy --prod /opt/echo \
    && test -f /opt/echo/dist/client/index.html

FROM node:${NODE_VERSION}-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0700 /data/echo
COPY --from=build /opt/echo /opt/echo
ENV NODE_ENV=production ECHO_HOME=/data/echo ECHO_SERVICE=1
USER node
WORKDIR /data/echo
RUN node /opt/echo/dist/bin.mjs serve --help > /dev/null
# Optionally pass -e ECHO_PUBLIC_URL=https://echo.example.com -e ECHO_MASTER_NAME="VPS Master"
VOLUME ["/data/echo"]
EXPOSE 3773

CMD ["node", "/opt/echo/dist/bin.mjs", "serve", "--host", "0.0.0.0", "--port", "3773", "--base-dir", "/data/echo/t3"]
