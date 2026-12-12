FROM node:24-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY *.mjs index.html link.js ./
USER node
CMD ["node","bot.mjs"]
