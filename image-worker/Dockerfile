FROM node:20-alpine
RUN apk add --no-cache vips-dev python3 make g++
WORKDIR /app
COPY package.json .
RUN npm install --omit=dev
COPY src ./src
CMD ["node", "src/worker.js"]
