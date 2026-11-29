FROM oven/bun:1.4.3-alpine

# The Supervisor builds this image from this folder, so the bundled server and panel
# (built by `bun run build:app` and committed under dist/) are copied in as they are.
WORKDIR /srv
COPY dist/server.js /srv/server.js
COPY dist/web /srv/web

ENV WEB_DIR=/srv/web \
    DATA_DIR=/data \
    INGRESS_PORT=8099

CMD ["bun", "/srv/server.js"]
