FROM debian:bookworm-slim AS native
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY packages/tooling/build-engines.sh /tmp/build-engines.sh
RUN sh /tmp/build-engines.sh /release/bin

FROM node:22-bookworm-slim AS workspace
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/webapp/package.json packages/webapp/package.json
COPY packages/website/package.json packages/website/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/obsidian/package.json packages/obsidian/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/ocr/package.json packages/ocr/package.json
COPY packages/tooling/package.json packages/tooling/package.json
RUN pnpm --filter amarre --filter @amarre/webapp --filter @amarre/server --filter @amarre/obsidian --filter @amarre/ocr --filter @amarre/tooling install --frozen-lockfile
COPY . .
RUN pnpm run build:app \
    && pnpm --config.inject-workspace-packages=true --config.offline=true --filter @amarre/ocr deploy --prod /release/ocr \
    && pnpm --config.inject-workspace-packages=true --config.offline=true --filter @amarre/server deploy --prod /release/server

FROM node:22-bookworm-slim
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 curl ca-certificates util-linux && rm -rf /var/lib/apt/lists/* && useradd --uid 10001 --create-home amarre
WORKDIR /opt/amarre/app
COPY --from=native /release/bin /opt/amarre/engine/bin
COPY --from=workspace /release/server packages/server
COPY --from=workspace /release/ocr packages/ocr
COPY --from=workspace /src/packages/webapp/dist packages/webapp/dist
COPY README.md LICENSE THIRD_PARTY.md run-local.sh fetch-models.sh ./
COPY licenses licenses
RUN install -d -m 700 -o amarre -g amarre /data /opt/amarre/engine/tmp /opt/amarre/engine/models
ENV AMARRE_ENGINE=/opt/amarre/engine AMARRE_DATA=/data
USER amarre
EXPOSE 8765
CMD ["./run-local.sh"]

