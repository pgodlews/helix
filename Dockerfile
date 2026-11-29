# Helix in one image: the built page, the small server, and the tools that fetch and
# build the data. The image holds no data. On first start the container downloads it from
# the public sources into the /data volume (see README), which takes a while; later starts
# reuse the volume.
#
#   docker build -t helix .
#   docker run -p 127.0.0.1:8080:8080 -v helix-data:/data helix

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 curl ca-certificates bcftools tabix \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY tools ./tools
COPY package.json LICENSE README.md ./
# The server reads the tiles through public/data; setup points that link at /data/tiles.
RUN mkdir -p /data public && chown node:node /data public
ENV HELIX_DATA=/data HOST=0.0.0.0 PORT=8080
USER node
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["tools/docker-entrypoint.sh"]
CMD ["serve"]
