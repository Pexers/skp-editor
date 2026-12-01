# Builds the static site: public/ plus the browser dependencies copied into public/vendor.
FROM node:20-alpine AS site
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY scripts ./scripts
COPY public ./public
RUN node scripts/vendor.js

# The tests run the same modules the browser loads, in Node.
FROM site AS test
COPY test ./test
USER node
CMD ["node", "--test", "test/"]

# Serves the site the same way GitHub Pages does: static files only.
FROM nginx:1.27-alpine AS app
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=site /app/public /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
