# Build from the textileone folder: docker build -f server-mongo/Dockerfile .
FROM public.ecr.aws/docker/library/node:22-slim AS build
WORKDIR /src
COPY server-mongo/package*.json server-mongo/
COPY web/package*.json web/
RUN cd server-mongo && npm install --no-audit --no-fund && cd ../web && npm ci --no-audit --no-fund
COPY server-mongo server-mongo
COPY web web
RUN cd web && npm run build && cd ../server-mongo && npm run build && npm prune --omit=dev
FROM public.ecr.aws/docker/library/node:22-slim
ENV NODE_ENV=production WEB_DIR=/app/web
WORKDIR /app/server
COPY --from=build /src/server-mongo/node_modules node_modules
COPY --from=build /src/server-mongo/dist dist
COPY --from=build /src/web/dist /app/web
USER node
EXPOSE 8080
CMD ["node","dist/main.js"]
