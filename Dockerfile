# Backend-only image. Build from this folder: docker build .
FROM public.ecr.aws/docker/library/node:22-slim AS build
WORKDIR /src
COPY package*.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM public.ecr.aws/docker/library/node:22-slim
ENV NODE_ENV=production
WORKDIR /app/server
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/dist dist
USER node
EXPOSE 8080
CMD ["node","dist/main.js"]
