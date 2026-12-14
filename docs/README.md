---
description: Documentation index for homeDX platform
---

# Docs Index

- `../CLAUDE.md` – guidance for AI coding agents working in this repo (commands, conventions, regulatory guardrails)

## Development setup

- `WSL2_MOBILE_SETUP.md` – WSL2 + Flutter mobile development setup
- `WSL2_PORT_FORWARDING.md` – WSL2 port forwarding, `API_BASE_URL`, connectivity checks (`scripts/wsl/` helpers)
- `ENV_SETUP.md` – Environment variables (backend + Flutter + Cube assets)

## Component docs

- `MOBILE_APP.md` – Flutter app setup, Cube flow, web builds
- `APP_FUNCTIONALITIES.md` – Feature matrix, gaps, and prioritized backlog
- `FOLDER_STRUCTURE.md` – Project layout and API entry points
- `APPOINTMENTS_VIDEO.md` – Doctor appointments and Daily.co video calls
- `NAS_DEPLOY.md` – LAN preview deploy (Docker on NAS)
- `PROD_DEPLOY.md` – Production deployment (EU, Docker Compose, TLS, backups, GlitchTip error tracking)
- `RUNBOOK.md` – Operations: monitoring, incident and PHI/vigilance escalation, restore, secret rotation
- `RELEASE_SIGNING.md` – Android upload keystore, key.properties, AAB build, Play App Signing
- `IOS_SETUP.md` – iOS build on a Mac with a free Apple ID and the local Cube SDK

## Frontend

- `../frontend/README.md` – Frontend apps index
- `../frontend/mobile/hdx_mobile/PAYMENT_INTEGRATION.md` – Stripe / PayPal REST flow

## Non-code project work

- `../work/README.md` – Market, meetings, roadmap, partnerships, brand, finance, notes (anything project-related that is not code)

## API note

Clients talk to the NestJS backend over **REST only**:

- Mobile API: `POST /gg-homedx-json/gg-api/v1/<endpoint>`
- Auth: `Authorization: Bearer <jwt>` or `x-auth-token` header
- Public routes (login, register, status flags): no token required

Infrastructure exception: `GET /health` and `GET /health/ready` (no prefix, public, no data) for probes.

There is no `/graphql` endpoint in this repository.
