FROM node:24-bookworm-slim
WORKDIR /opt/nagi
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir -p /data && chown node:node /data
COPY *.mjs ./
USER node
ENV NAGI_STATE_DIR=/data
CMD ["node","server.mjs"]
