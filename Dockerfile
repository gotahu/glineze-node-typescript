FROM node:26.13.1-bookworm

WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .

RUN npm run build

# Coolify の「Include Source Commit in Build」が有効なときに渡される。
# ビルドのキャッシュを保つため、ビルドの後で受け取る。
ARG SOURCE_COMMIT
ENV SOURCE_COMMIT=${SOURCE_COMMIT}

CMD ["npm", "run", "start"]
