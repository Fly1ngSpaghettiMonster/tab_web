# TAB web viewer

This is the browser page behind a TAB share link (`https://tab.aabder.xyz/view#<token>`). It shows a shared trip live:

- **Map:** the car's position, its direction and GPS accuracy, and the route so far. It uses the app's colours and the same OpenFreeMap style.
  - The trip is played back about 2 s behind the newest fix, as in the app. The car therefore moves continuously and at an even speed instead of stopping at every fix, and the route is drawn exactly up to the car. The camera stays locked on it.
  - Zooming keeps the lock.
  - Panning the map releases it, and a **Recenter** button appears at the top to lock on again.
- **Status card:** speed, distance, time, average, moving average and max, computed live. Pauses count neither as time nor as distance, and while the trip is paused the figures stand still.
- **Timeline:** drag it to step back through the trip. The map moves the car to that moment and shows the analytics at that point in a popup. The car stays there when you let go, while the live data keeps coming in.
  - The **LIVE** badge at the top of the page becomes **Go live** while you're looking back.
  - Pressing **Go live** jumps to the current position and follows it again.
- **Version mark:** the running website and API versions (`web … · api …`), shown faintly on every screen, including the admin dashboard.

The same site also holds the **admin area** at `https://tab.aabder.xyz/admin`:

| Address | Shows |
| --- | --- |
| `/view#<token>` | A share link (share links only) |
| `/admin` | The admin login (first visit in a tab), then the list of every journey in the database |
| `/admin#<sessionId>` | One journey in the same viewer |
| `/admin#analytics` | **Analytics**: journey statistics over a date range (map layers for routes, time spent, speed, stops and GPS quality; speed bands; distance vs duration) and the IoT pipeline's health (end-to-end latency, ingest rate, how sessions end). It replaces the Grafana dashboard. |

**Deleting a journey** (e.g. a duplicate): right-click it (long-press on a phone) in the journey list, the Analytics trip list or on its route on the Analytics map, choose **Delete journey permanently…** and confirm. It removes the journey and all its GPS samples from the server for good; the copy on the phone stays. The share viewer under `/view` has no delete.

The admin key is typed into the login screen and kept in `sessionStorage`, so it survives reloads of the tab but not closing it; closing the tab is the log out (there is no Log out button). The **Journeys | Analytics** switcher at the top left moves between the two admin pages. An admin key put after `/view#` no longer opens anything ("Link not available").

The backend (`tab_service`) only stores raw GPS samples. The viewer derives everything with `src/geo/track.ts`, `gaps.ts`, `spline.ts`, `playback.ts`, `stats.ts` and `speedColors.ts`. These are copies of the same files in `tab_mobile/src/geo/`. **Keep them in sync** so the route and numbers on the web match the app:
- the filtered track, held still while standing still,
- the route drawn as a smooth curve,
- dotted lines where there was no GPS,
- the same distance and speeds.

Stack: Vite, React, TypeScript, MapLibre GL JS and the SignalR client. The build output is static files, served by nginx.

How it works inside (data flow, calculations, drawing, reconnects): see [TECHNICAL.md](TECHNICAL.md).

## How it fits together

The viewer is served on the same origin as the API, so it needs no CORS and no configuration:

```
https://tab.aabder.xyz/view...   -> NPM custom location -> tab_web container (nginx, this repo)
https://tab.aabder.xyz/admin...  -> NPM custom location -> tab_web container (same page)
https://tab.aabder.xyz/*         -> NPM proxy host      -> tab_service container (API + /hubs/trip)
```

The page reads the token from the URL fragment. Browsers never send the fragment to a server. The page then calls `Join(token)` on `/hubs/trip`, which returns everything recorded so far, followed by live `Samples` events. If the connection drops, it reconnects and joins again to fill the gap.

## Deploy

The live site is deployed with `deploy.sh` in the folder above this repository (`./deploy.sh web`, from Git Bash). It builds a versioned image locally, tags the commit with the version and pushes the tag, sends the image to the home server over SSH and starts it there with `docker compose`. Uncommitted changes stop it.

To run the container by hand:

```bash
docker compose up -d --build        # serves http://<host>:8082/view (port: TAB_WEB_PORT, default 8082)
```

In **Nginx Proxy Manager**, open the existing `tab.aabder.xyz` proxy host. Under **Custom Locations**, add:

- **Location:** `/view`
- **Scheme / Forward host / port:** `http` / the LAN IP of the machine running this container / `8082`

Add a second Custom Location, set up exactly like `/view`, for the admin area:

- **Location:** `/admin`
- **Scheme / Forward host / port:** `http` / the same host / `8082`

NPM passes the path through unchanged. nginx here serves `/view`, `/view/…` (with `index.html` as fallback), `/admin` and `/admin/…` (the same `index.html`; the page's assets stay under `/view/assets/`). Everything else still goes to the API. Without the `/admin` location, `https://tab.aabder.xyz/admin` reaches the API and the admin area is unavailable.

If the container runs on a Windows PC instead, also allow port 8082 through the firewall (Administrator PowerShell):

```powershell
New-NetFirewallRule -DisplayName "TAB web 8082 (LAN)" -Direction Inbound -Protocol TCP -LocalPort 8082 -Action Allow -Profile Private -RemoteAddress LocalSubnet
```

Check: `https://tab.aabder.xyz/view` should show "No trip selected". A link shared from the app should show the trip. `https://tab.aabder.xyz/admin` should show the admin login.

### Version

A version is the UTC date plus a 2-second tick of that day (0 to 43199), e.g. `2026.12.01-35122`. The deploy script (via `version.sh`) sets `TAB_VERSION` and `GIT_SHA` (short commit hash) before `docker compose build`; without them the build is called `dev`. The image is tagged `tab_web-web:<version>`, both values are image labels, and the version is pushed as a git tag. The server keeps the newest 5 images, so `deploy.sh --rollback web <version>` can start an older one.

Check what is running: `https://tab.aabder.xyz/view/version.json` returns `{"version":"…"}`.

## Develop

```bash
npm install
npm run dev                          # http://localhost:5173/view/#<token>, http://localhost:5173/admin
```

Vite proxies `/api`, `/health` and `/hubs` to the backend at `http://localhost:8080`. To use another backend, set `TAB_BACKEND=http://host:port`.

To get a token, start sharing from the app (or `POST /api/sessions` with the API key in `X-Api-Key`) and take the part of the link after `#`.

`npm run build` type-checks the code and writes the static site to `dist/`.

## Notes

- MapLibre's web worker is shipped as its own asset (`maplibre-gl-worker-*.mjs`, set up via `setWorkerUrl` in `LiveMap.tsx`). nginx serves it as `application/javascript`, which module workers require.
- The page sends `Referrer-Policy: no-referrer`, so the map tile servers don't even learn which page loaded them. The token itself is in the fragment, which browsers never send anyway.
