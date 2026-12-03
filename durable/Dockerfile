# Pi Durable worker: crash-safe delivery of PR Agent runs. Build context: this directory.
#   docker build -t pr-agent-durable durable/
# Mount a persistent volume at /data: the SQLite file there is the durable state.
FROM node:24-slim

ENV NODE_ENV=production \
    PORT=8787 \
    PI_DURABLE_DB=/data/durable.sqlite

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src
RUN mkdir -p /data && chown -R node:node /data /app
USER 1000:1000
VOLUME ["/data"]

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "src/main.ts"]
