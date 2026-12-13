# Builds the server from source, so the image depends on nothing but this repo.
# scripts/build.sh produces dist/, the same output the npm package ships.

FROM node:22.23.4-slim AS build

WORKDIR /app
RUN npm install -g pnpm@10

# Dependencies first, so a source-only change reuses this layer.
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY src ./src

# esbuild bundles src, marks libsodium/undici external, and copies the WASM
# files the Cardano libraries load at runtime into dist/.
RUN pnpm build

FROM node:22.23.4-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g pnpm@10

# Only the runtime dependencies — the three packages left external to the
# bundle. Everything else is already inside dist/index.js.
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts && pnpm store prune

COPY --from=build /app/dist ./dist

ENV MCP_TRANSPORT=http
ENV PORT=3000
EXPOSE 3000

# Supply CHAIN_API_KEY and CHAIN_API_ENDPOINT at run time (README: "Chain provider").

CMD ["node", "dist/index.js"]
