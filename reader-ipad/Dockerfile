# Railway-ready image (not deployed yet). Mount a volume at /data.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY app ./app
ENV NODE_ENV=production DATA_DIR=/data PORT=8790 TRUST_PROXY=1
EXPOSE 8790
CMD ["node", "server/server.mjs"]
