# syntax=docker/dockerfile:1
FROM ubuntu:24.04

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git unzip \
    && rm -rf /var/lib/apt/lists/*

# Install Vite+ (vp)
RUN curl -fsSL https://vite.plus | bash
ENV PATH="/root/.vite-plus/bin:${PATH}"

WORKDIR /app
COPY . .

RUN node scripts/overlay.ts apply
RUN node scripts/run-in-build.ts --filter @t3tools/web --filter t3 build

ENV NODE_ENV=production
ENV ECHO_HOME=/data/echo
# Optionally pass -e ECHO_PUBLIC_URL=https://echo.example.com -e ECHO_MASTER_NAME="VPS Master"
VOLUME ["/data/echo"]
EXPOSE 3773

WORKDIR /app/.build/t3code
CMD ["node", "apps/server/dist/bin.mjs", "--host", "0.0.0.0", "--port", "3773", "--base-dir", "/data/echo/t3", "--no-browser"]
