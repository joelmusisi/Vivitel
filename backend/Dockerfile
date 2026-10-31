# VPS API image (same build the systemd install runs: build/vps_server.js).
# Stage 1 compiles TypeScript with dev deps; stage 2 ships prod deps + build output only.

FROM node:20-bullseye AS build
WORKDIR /usr/src/app
# Native modules (better-sqlite3) need a toolchain when no prebuilt binary matches.
RUN apt-get update && apt-get install -y build-essential python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:vps && npm prune --omit=dev

FROM node:20-bullseye-slim
WORKDIR /usr/src/app
ENV NODE_ENV=production
COPY --from=build /usr/src/app/package.json ./package.json
COPY --from=build /usr/src/app/node_modules ./node_modules
COPY --from=build /usr/src/app/build ./build
COPY --from=build /usr/src/app/proto ./proto
# Runs as the host `node` uid/gid from the chart's securityContext; data lives on hostPath mounts.
EXPOSE 8787
CMD ["node", "build/vps_server.js"]
