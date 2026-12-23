FROM node:20-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates ffmpeg python3 make g++ git \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
ENV NODE_ENV=production DATA_DIR=/data
RUN mkdir -p /data && chown -R node:node /app /data
VOLUME ["/data"]
USER node
CMD ["node", "index.js"]
