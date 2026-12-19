FROM node:24-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
# /data holds the SQLite database; owned by the unprivileged "node" user so a fresh named volume inherits it
RUN mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -q -O /dev/null http://127.0.0.1:3000/ || exit 1
CMD ["node", "server.js"]
