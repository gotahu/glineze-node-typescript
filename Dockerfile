# ビルドには devDependencies（TypeScript など）が要るため、実行用のイメージと分ける。
FROM node:26.15.1-bookworm AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:26.15.1-bookworm

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist

# Coolify の「Include Source Commit in Build」が有効なときに渡される。
# ビルドのキャッシュを保つため、最後に受け取る。
ARG SOURCE_COMMIT
ENV SOURCE_COMMIT=${SOURCE_COMMIT}

# npm を介すと停止の合図（SIGTERM）が Node.js に届かないことがあるため、直接起動する。
# 実行環境や .env の NODE_ENV=development で、管理画面がログインなしで開くことのないよう固定する。
CMD ["env", "NODE_ENV=production", "node", "--env-file-if-exists=.env", "dist/app.js"]
