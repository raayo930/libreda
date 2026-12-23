FROM node:22-alpine

WORKDIR /usr/src/app

COPY package*.json ./

RUN npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force

COPY . .

RUN chown -R node:node /usr/src/app
USER node

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD [ "node", "server/index.js" ]
