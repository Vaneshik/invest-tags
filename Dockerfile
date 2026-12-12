FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4
WORKDIR /app
RUN addgroup -S -g 10001 invest && adduser -S -D -H -u 10001 -G invest invest \
    && mkdir /data /app/certs && chmod 700 /data && chown invest:invest /data
COPY --chmod=0444 certs/tbank-root.pem ./certs/tbank-root.pem
COPY --chmod=0444 app.mjs bot.mjs connections.mjs history.mjs invest.mjs menu.mjs mini.mjs messages.mjs ops.mjs \
     setup.mjs transport.mjs vault.mjs web.mjs index.html link.js theme.css mark.svg ./
USER 10001:10001
CMD ["node","--disable-sigusr1","--disable-proto=throw","bot.mjs"]
