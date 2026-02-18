FROM node:24-alpine3.21

ENV TZ=Europe/Berlin
RUN ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone
ENV LANG=de_DE.UTF-8
ENV LC_ALL=de_DE.UTF-8

RUN mkdir -p /home/node/app/node_modules && chown -R node:node /home/node/app

WORKDIR /home/node/app

USER node

COPY --chown=node:node package*.json ./

RUN npm install

COPY --chown=node:node . .

RUN npx esbuild ./main.ts --bundle --outfile=public/main.js --format=esm --minify

EXPOSE 8000
EXPOSE 3001

CMD ["npx", "tsx", "app.ts"]