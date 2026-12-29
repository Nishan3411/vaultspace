# Built and run once with Docker 29.5 on linux/arm64 (Colima), 30 December 2026.
# Base images are pinned by digest; the digests were read from the registries on 2026-12-30.

FROM node:26.15.0-alpine@sha256:df75aada7d777a1df91caffb68473c444bd6c9704280d878e6d66b4f638a58d3 AS web
WORKDIR /src/web
ENV NEXT_TELEMETRY_DISABLED=1
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS server
WORKDIR /src
ENV CGO_ENABLED=0
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY --from=web /src/web/out/ internal/webui/dist/
RUN go build -trimpath -ldflags="-s -w" -o /out/vaultspace ./cmd/vaultspace && mkdir /out/data

# No shell and no package manager; "nonroot" is uid 65532.
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=server /out/vaultspace /vaultspace
# A new named volume copies this directory's owner, so the server can write to it.
COPY --from=server --chown=65532:65532 /out/data /data
USER 65532:65532
# Every interface, but only inside the container's own network.
ENV VAULTSPACE_ADDR=0.0.0.0:7350 VAULTSPACE_DATA_DIR=/data
VOLUME /data
EXPOSE 7350
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["/vaultspace", "healthcheck"]
ENTRYPOINT ["/vaultspace"]
