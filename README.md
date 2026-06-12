# TS Soundboard

A simple Go soundboard web app for serving local audio files over HTTP or Tailscale tsnet.

![webui](webui.png)

## Docker Compose

The included `compose.yaml` pulls the published Docker package from GitHub Container Registry.

Start the soundboard:

```sh
services:
  ts-soundboard:
    image: ghcr.io/ironicbadger/ts-soundboard:latest
    container_name: ts-soundboard
    restart: unless-stopped
    volumes:
      - ./sounds:/sounds:ro
      - ts-soundboard-data:/data
    environment:
      SOUNDBOARD_AUDIO_DIR: /sounds
      SOUNDBOARD_ADDR: ":443"

      SOUNDBOARD_TSNET: "true"
      SOUNDBOARD_TSNET_HOSTNAME: soundboard
      SOUNDBOARD_TSNET_MODE: https
      SOUNDBOARD_TSNET_AUTHKEY: tsauthkey-...
      SOUNDBOARD_TSNET_STATE_DIR: /data/tsnet-state

volumes:
  ts-soundboard-data:
```

## License

MIT
