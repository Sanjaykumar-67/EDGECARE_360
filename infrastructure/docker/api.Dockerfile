FROM node:22-alpine

WORKDIR /workspace

ARG SERVICE_WORKSPACE

COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages

RUN npm ci
RUN npm run build --workspace=@edgecare/shared-types \
  && npm run build --workspace=@edgecare/validation \
  && npm run build --workspace=@edgecare/api-core \
  && npm run build --workspace=${SERVICE_WORKSPACE}

ENV NODE_ENV=production
EXPOSE 9000 8001 8002 8003

CMD ["npm", "run", "start", "--workspace=@edgecare/cloud-api"]
