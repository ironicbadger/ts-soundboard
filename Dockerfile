FROM golang:1.26-alpine AS build

WORKDIR /src
COPY go.mod go.sum* ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/ts-soundboard .

FROM alpine:3.22

RUN apk add --no-cache ca-certificates \
  && adduser -D -H -u 10001 app \
  && mkdir -p /sounds /data \
  && chown -R app:app /sounds /data

COPY --from=build /out/ts-soundboard /usr/local/bin/ts-soundboard

USER app
ENV SOUNDBOARD_AUDIO_DIR=/sounds \
    SOUNDBOARD_TSNET_STATE_DIR=/data/tsnet-state

EXPOSE 80 443 8080
VOLUME ["/sounds", "/data"]
ENTRYPOINT ["ts-soundboard"]
