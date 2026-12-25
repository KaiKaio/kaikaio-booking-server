FROM node:18-alpine
WORKDIR /app
COPY package.json package-lock.json* npm-shrinkwrap.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund; npm cache clean --force
COPY . .
RUN npm run build && \
    npm prune --omit=dev && \
    npm cache clean --force
RUN apk add --no-cache tzdata && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone
ENV NODE_ENV=production \
    EGG_SERVER_ENV=prod \
    NODE_OPTIONS="--max-old-space-size=192"
ENV TZ=Asia/Shanghai
EXPOSE 7009
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "const http=require('http');const port=process.env.PORT||7009;const req=http.get({hostname:'127.0.0.1',port,path:'/'},()=>process.exit(0));req.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),4000)"
CMD ["node", "./node_modules/egg-scripts/bin/egg-scripts.js", "start", "--title=egg-server-kaikaio-booking-server"]

# docker pull kaikaioano/kaikaio-booking-server:branch-master
# docker build -t kaikaio-booking-server:branch-master .

# 运行前 export EGG_KEYS/MYSQL_HOST/MYSQL_PORT/MYSQL_USER/MYSQL_PASSWORD/MYSQL_DB/JWT_PUBLIC_KEY（参考 .env.example）
# 环境变量统一使用 PORT / MYSQL_DB / JWT_PUBLIC_KEY；旧名 APP_PORT / MYSQL_DATABASE / JWT_SECRET_KEY 已废弃
# docker run 
# -d --name kaikaio-booking-server -p 7009:7009 
# -e EGG_KEYS=$EGG_KEYS -e PORT=7009 -e MYSQL_HOST=host.docker.internal 
# -e MYSQL_PORT=3306 -e MYSQL_USER=$MYSQL_USER -e MYSQL_PASSWORD=$MYSQL_PASSWORD 
# -e MYSQL_DB=$MYSQL_DB 
# -e REMOTE_USER_SERVICE_URL=http://host.docker.internal:4000
# -e JWT_PUBLIC_KEY="$(cat ./config/ssl_key/rsa_public_key.pem)"
# kaikaioano/kaikaio-booking-server:branch-master

# docker run -d --name kaikaio-booking-server -p 7009:7009 -v F:/Kaikaio_Booking_Server_Files:/app/app/public/upload -e PORT=7009 -e REMOTE_USER_SERVICE_URL=http://host.docker.internal:4000 -e MYSQL_HOST=host.docker.internal -e MYSQL_PORT=3306 -e MYSQL_USER=$MYSQL_USER -e MYSQL_PASSWORD=$MYSQL_PASSWORD -e MYSQL_DB=$MYSQL_DB -e JWT_PUBLIC_KEY="$(cat ./config/ssl_key/rsa_public_key.pem)" kaikaioano/kaikaio-booking-server:branch-master
