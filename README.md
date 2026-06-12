# TS Soundboard

A simple Go soundboard web app for serving local audio files over HTTP or Tailscale tsnet.

![webui](webui.png)

## Docker Compose

The included `compose.yaml` pulls the published Docker package from GitHub Container Registry.

Start the soundboard:

```yaml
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
      SOUNDBOARD_TSNET_AUTHKEY: tskey-auth-...
      SOUNDBOARD_TSNET_STATE_DIR: /data/tsnet-state
      TSNET_FORCE_LOGIN: "1"

volumes:
  ts-soundboard-data:
```

`TSNET_FORCE_LOGIN` makes tsnet consume the auth key on first start. Keep the `/data` volume so Tailscale state persists across restarts.

## License

MIT
