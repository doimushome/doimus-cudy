# doimus-cudy

Cudy routers on your LAN through their own LuCI web interface — no cloud, no vendor
account, no external service.

## Setup

1. Install the plugin from the Doimus app's **Add plugin** catalog (or paste this repo's
   git URL under **Manual**).
2. Open **Configure** and enter the router address plus the administrator username and
   password you use at `http://<router-address>/`. The password is stored encrypted on
   the hub and sent only to the router.
3. Save. The router card appears on the dashboard within a few seconds.

## Config

| Field | Required | Description |
|---|---|---|
| Router address | yes | LAN IP or hostname, e.g. `192.168.1.253`. Reserve it in DHCP if possible. |
| Router username | yes | The router's web administrator username. |
| Router password | yes | The router's web administrator password. |
| Poll interval | no | Status refresh in seconds (default 60). |

## Devices

| Device | Type | Capabilities |
|---|---|---|
| Router | `bridge` | `online`, `reboot` |

The card shows model, firmware, uptime, WAN address, connected client count, CPU and
memory load. Tapping **Reboot router** uses the same action as the router's web UI; it
drops the network briefly, so the hub asks before the command is sent from the app.

v1 does not expose mesh nodes, SMS, VPN, WISP or per-client internet switches.

## Tests

```bash
npm test
```

## License

MIT — see [LICENSE.md](./LICENSE.md).

### NOTICE

No code from [usersaynoso/ha-cudy-router](https://github.com/usersaynoso/ha-cudy-router) (GPL-3.0) is included. The LuCI endpoint
paths and login algorithm are protocol facts, observed on the router's own pages and
documented in that project; this implementation was written independently for Doimus.
