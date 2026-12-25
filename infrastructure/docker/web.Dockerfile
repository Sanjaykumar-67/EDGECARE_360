FROM node:22-alpine AS build

WORKDIR /workspace

ARG VITE_CLOUD_API_URL=http://localhost:5173/cloud
ARG VITE_HOSPITAL_A_API_URL=http://localhost:5173/hospital-a
ARG VITE_HOSPITAL_B_API_URL=http://localhost:5173/hospital-b
ARG VITE_HOSPITAL_C_API_URL=http://localhost:5173/hospital-c
ENV VITE_CLOUD_API_URL=$VITE_CLOUD_API_URL \
  VITE_HOSPITAL_A_API_URL=$VITE_HOSPITAL_A_API_URL \
  VITE_HOSPITAL_B_API_URL=$VITE_HOSPITAL_B_API_URL \
  VITE_HOSPITAL_C_API_URL=$VITE_HOSPITAL_C_API_URL

COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages

RUN npm ci
RUN npm run build --workspace=@edgecare/shared-types \
  && npm run build --workspace=@edgecare/validation \
  && npm run build --workspace=@edgecare/web

FROM nginx:1.27-alpine
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
EXPOSE 80
