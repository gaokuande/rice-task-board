FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY server.mjs ./
COPY lib ./lib
COPY public ./public

ENV NODE_ENV=production
ENV PORT=19600
ENV BIND=0.0.0.0
ENV DATA_DIR=/app/data

RUN mkdir -p /app/data
EXPOSE 19600

CMD ["node", "server.mjs"]
