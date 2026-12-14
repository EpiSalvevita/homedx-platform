# HomeDX NAS deployment (Ugreen / Docker)

Deploy the **web app**, **backend API**, **PostgreSQL**, and an **Android APK download** on your LAN so colleagues can review the product.

## What runs where

| Piece | NAS role | Colleague access |
|-------|----------|------------------|
| **nginx** (`:8080`) | Serves Flutter web + APK file | Browser: `http://NAS_IP:8080` |
| **backend** (`:4000`) | NestJS API | Used by web/APK (not opened directly) |
| **postgres** | Database | Internal only |
| **APK file** | Static download | `http://NAS_IP:8080/downloads/hdx-mobile.apk` |

Web and mobile are **separate artifacts** from the same Flutter project; the NAS hosts static files and the API, not a “running mobile app.”

## Prerequisites

- Ugreen NAS with **Docker** (Compose)
- Your dev machine: Flutter SDK, Node (for local builds)
- Colleagues on the **same Wi‑Fi/LAN** as the NAS

## 1. Clone on the NAS (or copy `deploy/nas`)

```bash
git clone https://github.com/EpiSalvevita/homedx-platform.git
cd homedx-platform/deploy/nas
cp .env.example .env
# Edit .env: POSTGRES_PASSWORD, JWT_SECRET, CORS_ORIGINS, APP_URL=http://YOUR_NAS_IP:4000
# For signup/reset emails: SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM, WEB_APP_URL
```

## 2. Build web + APK (on dev machine)

Set your NAS LAN IP (find it in the NAS network settings):

```bash
cd homedx-platform/deploy/nas
chmod +x build-artifacts.sh
HOMEDX_NAS_IP=192.168.178.88 ./build-artifacts.sh
```

This fills `deploy/nas/web/` and `deploy/nas/downloads/hdx-mobile.apk` (with `HOMEDX_DEMO_NO_INCUBATION=1`: `downloads/hdx-mobile-demo-noincubation.apk` instead; see *Remote demo on a tablet*).

The script temporarily sets `frontend/mobile/hdx_mobile/.env` to the NAS API URL for the
build, then **restores** your previous local `.env` (or removes the temp file if none existed).
Safe to run in the same tree you use for WSL/web/phone day-to-day.

Copy the whole `deploy/nas` folder to the NAS (SCP, SMB share, or git pull on NAS after push).

`API_BASE_URL` is **baked into** the web/APK build — rebuild if the NAS IP changes. The APK calls the API through nginx (`http://NAS_IP:WEB_PORT`, which proxies `/gg-homedx-json/`), so it does not depend on `BACKEND_PORT`.

## 3. Start the stack on the NAS

On the NAS (SSH or Ugreen Docker UI → Compose):

```bash
cd deploy/nas
chmod +x deploy.sh build-artifacts.sh
./deploy.sh
```

Uses `docker compose` or `docker-compose` automatically.

Or manually:

```bash
docker compose up -d --build
# or: docker-compose up -d --build
```

First boot runs Prisma migrations and seeds demo doctors.

Check logs:

```bash
docker compose logs -f backend
```

## 4. Ugreen Docker UI (GUI)

1. Docker → **Compose** → **Create**
2. Upload or paste `docker-compose.yml` from `deploy/nas`
3. Set env file from `.env`
4. Map ports **8080** (web) and **4000** (API) if the UI asks
5. Ensure `web/`, `downloads/`, and `nginx.conf` paths are mounted as in the compose file

## 5. Readable URL (e.g. `http://homedx.de:8080`)

The web app is served on port **8080** (Ugreen’s own UI already owns ports 80/443).

FritzBox does **not** have a “add DNS A-record” form under *Erweiterte Netzwerkeinstellungen* (that page is static routes, guest IPv4, etc.). It only publishes **`name.fritz.box`** for devices in the home network.

Use the name that already exists: **http://salvenas.fritz.box:8080/**

To pick a shorter name (`homedx.fritz.box`):

1. Open **http://fritz.box**
2. **Heimnetz → Netzwerk** (the device list, not *Erweiterte Netzwerkeinstellungen*)
3. Click **salveNAS** → **Bearbeiten** (pencil)
4. Set **Name** to `homedx` → apply
5. Open **http://homedx.fritz.box:8080/**

A real `http://homedx.de` URL is a public DNS record at the domain registrar, not a FritzBox setting. Do not point the public domain at this NAS unless you intend to put the preview on the internet (needs HTTPS).

Nginx reverse-proxies `/gg-homedx-json/` to the API, so the web build uses **same-origin** and does not bake in the NAS IP.

## 6. Share with colleagues

| Link | Purpose |
|------|---------|
| `http://salvenas.fritz.box:8080/` | App (LAN hostname, works today) |
| `http://homedx.fritz.box:8080/` | App (after renaming the NAS in Heimnetz → Netzwerk) |
| `http://NAS_IP:8080/` | App (raw IP still works) |
| `http://NAS_IP:8080/#/about` | Marketing page |
| `http://NAS_IP:8080/downloads/hdx-mobile.apk` | Install Android app |

**Phones:** install APK (allow unknown sources) or use Chrome on the web URL.

**Cube Bluetooth tests:** Android APK only; web shows a placeholder.

## 7. Demo logins

See `docs/APPOINTMENTS_VIDEO.md` for doctor accounts after seed (e.g. `anna.weber@homedx.local`).

## Remote demo on a tablet (WireGuard, no USB)

Use the Android APK on a tablet away from the office, with a real Cube over Bluetooth and the NAS as backend, reached through the FritzBox WireGuard VPN. No PC or USB cable is needed during the demo.

**Why a special build:** release APKs deny plain HTTP except to `localhost`/`127.0.0.1` (`android/app/src/main/res/xml/network_security_config.xml`). On Android 7+ that file also overrides `usesCleartextTraffic`, so the debug build does not help either. `build-artifacts.sh` sets `HDX_LAN_CLEARTEXT_HOSTS` to the NAS IP for the APK build, and `android/app/build.gradle.kts` then packages a network config that additionally allows cleartext to that host only. Traffic over the internet is encrypted by WireGuard; plain HTTP is used only from the tunnel exit to the NAS. Gradle only accepts RFC1918 IPs or `*.fritz.box` names (`.box` is a public TLD, so such a name only stays on the LAN when the FritzBox is your DNS; prefer the IP), and fails if the variable is set for an app bundle (AAB). `build-artifacts.sh` also rejects a `HOMEDX_NAS_IP` that is not a private IPv4 address and non-numeric ports.

**Caveats:**
- **Keep WireGuard on.** `192.168.178.0/24` is the FritzBox default subnet, so on someone else's Wi-Fi without the tunnel, another device can hold `.88`. The app would then send logins and results to it unencrypted.
- **Synthetic data only.** The NAS database must contain demo accounts and synthetic results only, never real patient data.
- **Internal demos only.** The APK is debug-signed with a cleartext exception. Do not hand it out beyond internal demos, and do not ship a store build with `HDX_LAN_CLEARTEXT_HOSTS` set (do not `export` it in your shell). Such builds carry the version suffix `-landemo` (e.g. `1.1.1-landemo` under Settings → Apps).

**One-time setup**
1. FritzBox: **Internet → Freigaben → VPN (WireGuard)** → add a connection for a single device → download/scan the config.
2. Tablet: install the **WireGuard** app, import the config. Full tunnel, or `AllowedIPs` containing `192.168.178.0/24`.

**Before each demo (from the dev machine, on the LAN)**
1. Update the NAS stack to the code you want to show: `git pull` on the NAS (or copy `deploy/nas` + `backend`), then `docker compose up -d --build`. Migrations run on boot.
2. Build the APK against the NAS IP (the bare IP works without DNS through the tunnel):
   ```bash
   cd deploy/nas
   HOMEDX_NAS_IP=192.168.178.88 HOMEDX_SKIP_WEB=1 ./build-artifacts.sh
   ```
   Optional: `HOMEDX_NAS_HOSTNAME=salvenas.fritz.box` (also allow that name). `HOMEDX_SKIP_APK=1` rebuilds only the web app. Release builds always run the real Cube incubation timer (`lib/core/constants.dart`). For a short demo, `HOMEDX_DEMO_NO_INCUBATION=1` builds a **profile** APK with `CUBE_USE_TIMER=false`: the Cube measures at once and the **results are not clinically valid**. Use it only with demo accounts and never on a real sample whose result matters.
   - The demo build is written to **`downloads/hdx-mobile-demo-noincubation.apk`**, never to `downloads/hdx-mobile.apk`. Each build deletes the other file from `deploy/nas/downloads/`, so the normal link never serves the demo build.
   - The demo app shows a fixed, non-dismissible banner "DEMO – ohne Inkubation, kein gültiges Ergebnis" on the test progress, submission and result screens.
   - The NAS build also sets `DEMO_DOCTOR_AVATARS=true` (fixed avatars for the demo doctors; off in every other build).
3. Copy the APK you built to the NAS (see *Copying artifacts to the NAS* below). When you switch between the normal and the demo build, also delete the other APK from the NAS `downloads/` folder.

**On the tablet**
1. Connect WireGuard. Check `http://192.168.178.88:8080/` opens in Chrome.
2. Download and install `http://192.168.178.88:8080/downloads/hdx-mobile.apk` (demo build: `…/downloads/hdx-mobile-demo-noincubation.apk`). It is signed with the dev machine's debug keystore, so it installs over a `flutter run` build from the same machine.
3. Log in with a demo account, then run the flow: Bluetooth scan → Cube → test → result → history → booking.

**Troubleshooting**
- *Login fails / timeout:* WireGuard not connected, or the APK was built for another IP or port (`API_BASE_URL` is baked in; it must be the nginx port, `:8080`, not `:4000`, which another service owns on the NAS). Test `http://192.168.178.88:8080/gg-homedx-json/gg-api/v1/get-be-status-flags` in the tablet browser (POST endpoint; any HTTP answer proves reachability).
- *`*.fritz.box` names do not resolve:* the tunnel does not use the FritzBox as DNS. Use the IP.
- *App closes during the Cube test (release only):* plug in USB once and check `adb logcat` for `ClassNotFoundException`/`NoSuchMethodError` in `de.chembio.cubelib`; the keep rules live in `android/app/proguard-rules.pro`.

## 8. Stop / update

```bash
docker compose down
# Rebuild artifacts, then:
docker compose up -d --build
```

## Troubleshooting

- **Web loads but login fails:** API not reachable — check `http://NAS_IP:8080/gg-homedx-json/gg-api/v1/get-be-status-flags` (nginx proxies this). If you still call the API on :4002 from a browser, that origin must be in `CORS_ORIGINS`.
- **`salvenas.fritz.box` does not open:** use **http://** (not https). That name exists only if the device uses the FritzBox as DNS (`192.168.178.1`). Public DNS (8.8.8.8, 1.1.1.1) returns NXDOMAIN. Fallback on LAN: `http://192.168.178.88:8080/`. If the IP works but the name hangs, the browser is likely trying IPv6 first.
- **Blank page:** ensure `web/` contains `index.html` from `build-artifacts.sh`.
- **APK download returns 403 Forbidden although the file exists:** the nginx log shows `open() "/usr/share/nginx/downloads/hdx-mobile.apk" failed (13: Permission denied)`. On Ugreen shares, new files and folders inherit the share's ACL, which blocks the container's `nginx` user (uid 101) even when `ls -l` shows the file as readable. Remove the ACL from the downloads folder:
  ```bash
  setfacl -b -R deploy/nas/downloads
  chmod 755 deploy/nas/downloads && chmod 644 deploy/nas/downloads/*
  docker exec homedx-web su -s /bin/sh nginx -c 'head -c1 /usr/share/nginx/downloads/hdx-mobile.apk >/dev/null && echo ok'
  ```
  The same applies to `web/` if the web app returns 403. Copying with `tar` (as below) does not carry the ACL over.
- **Copying artifacts to the NAS:** the Ugreen `rsync` only accepts configured paths (`invalid path`). Copy over SSH instead:
  ```bash
  tar -C deploy/nas/web -cf - . | ssh nas 'D=/path/to/deploy/nas; mkdir -p $D/web.new && tar -C $D/web.new -xf - && rm -rf $D/web.old && mv $D/web $D/web.old && mv $D/web.new $D/web'
  ssh nas 'docker restart homedx-web'   # bind mounts keep the old folder until restart
  ```
  Files replaced in place (e.g. `cat hdx-mobile.apk | ssh nas 'cat > …'`) need no restart.
- **No emails after signup / password reset:** set SMTP in `deploy/nas/.env` (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) and `WEB_APP_URL` to the public web origin (e.g. `http://homedx.de:8080`). Recreate the backend so Compose reloads the env file (`docker compose up -d --force-recreate backend` — a plain `restart` keeps the old password). Check `docker compose logs backend` for `SMTP is not configured` or `535 Authentication credentials invalid`. Use port **587** with STARTTLS (`SMTP_SECURE=false`); residential ISPs often block port 25. After changing mailer/UI code, rebuild web (`build-artifacts.sh`) so `/verify-email` exists for the confirmation link.
- **Video calls:** set `DAILY_API_KEY` and `DAILY_DOMAIN` in `.env`.
- **Backend crash loop (`CORS_ORIGINS is required`):** set `CORS_ORIGINS=http://YOUR_NAS_IP:8080` in `.env` (required when `NODE_ENV=production`).
- **Port 4000 already in use:** set `BACKEND_PORT=4002` (or another free port) in `.env`, update `APP_URL`, and rebuild the Flutter web artifact with matching `API_BASE_URL`.
- **Backend entrypoint permission denied on some NAS hosts:** keep `deploy/nas/docker-compose.override.yml` in place (Compose merges it automatically) until the backend image is rebuilt with the fixed Dockerfile.

## Security note

This is a **LAN preview** setup (HTTP, no TLS). Do not expose ports 4000/8080 to the public internet without HTTPS and hardening.
