# homeDX on svstage (staging)

Shared test server, reachable only over WireGuard: https://homedx.stage.intern.salvevita.de

- **Deploy:** push to the `staging` branch. `.github/workflows/svstage.yml` builds the API image (`backend/Dockerfile`) and the web image (Flutter web + nginx, `Dockerfile.web`) in GitHub Actions, pushes them to GHCR, and the self-hosted runner on svstage (label `svstage`) pulls and starts them in `/srv/staging/homedx`.
- **Rule:** changes go to `staging` first and reach `main` only after they were tested here.
- **Data:** test data only. The database starts empty; migrations run on start and the demo doctors (`*@homedx.local`) are seeded with `SEED_DOCTOR_PASSWORD`. Never load real patient data, uploads or a production dump.
- **Off on purpose:** no SMTP (no signup or reset mails), no Stripe/PayPal, no Daily video, no push.
- **Secrets:** `/srv/staging/homedx/.env` on the server (`POSTGRES_PASSWORD`, `JWT_SECRET`, `SEED_DOCTOR_PASSWORD`; mode 640, group deploy). Never commit or print them.
- **Marker:** nginx adds an orange strip "TESTUMGEBUNG (svstage)" over the top edge of the app (`nginx.conf`). The app code is unchanged.
- **Web only:** no APK is built here.
- **Reset:** `docker compose down -v && docker compose up -d` in `/srv/staging/homedx` drops the database and uploads.
