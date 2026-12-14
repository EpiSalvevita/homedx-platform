# homeDX Regulatory Engineering Gap-Scan

**Original scan:** 2026-07-02  
**Updated:** 2026-12-14 (engineering status of the 2026-12-13 launch blockers; open escalations)  
**Previous update:** 2026-10-07 (pending vs inconclusive display; 2026-07-22 result-path fix retained)  
**Scope:** `backend/` (NestJS/Prisma) and `frontend/mobile/hdx_mobile/` (Flutter)  
**Method:** static, read-only code/repo scan against
[`.cursor/rules/mdr-compliance.mdc`](../../.cursor/rules/mdr-compliance.mdc),
plus follow-up engineering closures.

> **What this document is:** a code-derived list of what regulatory-relevant
> artifacts and practices exist vs. are missing in this repository.
>
> **What this document is not:** a legal determination, a completed technical
> file, or a substitute for a PRRC / Cube manufacturer QMS / Notified Body.
> “Closed” means an *engineering* gap was addressed — not that homeDX is CE-conformant.

---

## 2026-12-14 engineering status

> **Engineering status only.** This section records which pull requests
> address the launch blockers from the 2026-12-13 assessment and what human
> action is still open. It is **not** a CE marking or conformity claim, and it
> does not decide MDR vs IVDR classification or class. "Gated" means the PR is
> engineering-complete and open, waiting for the named human sign-off; gated
> work is **not** on `main` and not in any build users have. The PRRC should
> review this section.

### Merged on `main`

- **#43** npm audit fix, critical advisories cleared.
- **#55** backend runtime Node 24 LTS.
- **#48** Android release signing fails closed without a real upload key (no
  debug-key signing); iOS privacy manifest (`PrivacyInfo.xcprivacy`), usage
  strings and store signing config.

### Launch blockers (2026-12-13) mapped to status

| # | Blocker | Engineering status | Remaining human action |
|---|---|---|---|
| 1 | Regulatory governance (PRRC, manufacturer of record, classification, technical file) | Out of scope for engineering | PRRC / management: name roles, sign off [`classification-draft.md`](./classification-draft.md), populate SRS, ISO 14971, IEC 62366, traceability, PMS |
| 2 | Release builds signed with the debug key | Fixed on `main` (#48) | Manual: create and store the upload keystore; enrol in Play App Signing |
| 3 | targetSdk too low for Play Store | Gated (#54, target API 36 with Cube SDK receiver workaround) | Cube hardware test end to end; PRRC sign-off |
| 4 | iOS not store-ready | Config on `main` (#48) | Manual: paid Apple Developer account, team, Xcode build on a Mac; DPO review of privacy declarations |
| 5 | No account deletion (GDPR Art. 17) | Gated (#46, deletion by anonymisation) | PRRC, DPO and legal sign-off on retention of anonymised health and result records |
| 6 | No production infrastructure | Gated (#49: production infra, health probes, PHI-scrubbed error tracking, encrypted backups) | DPO and PRRC sign-off; manual: choose and set up hosting, processor agreements |
| 7 | Result wording and colours (positive/error overlap, pre-consent badge, "Gültig bis", "Empfohlen") | Gated (#51) | PRRC sign-off (IEC 62366-1 use-error risk) |
| 8 | Questionnaire content not medically approved | Not an engineering item | Medical approval of RheumaCheck V04 content (see [`questionnaire-submissions-v1.md`](./questionnaire-submissions-v1.md)) |

### Other gated PRs (engineering-complete, open)

| PR | Change | Gate |
|---|---|---|
| #44 | No Cube result rows in logs outside debug builds (PHI) | DPO acknowledgement; on-device logcat check |
| #45 | Login gated on email verification; terms/privacy consent at signup | Legal/product |
| #56 | Rotating refresh tokens with reuse detection; TOTP MFA for ADMIN/DOCTOR (stacked on #45) | Human sign-off on the 30 s reuse grace window, 12 h privileged session, MFA required for ADMIN only |
| #47 | Shop catalogue from backend, server-side cart pricing, admin refunds | Product/finance; PRRC/legal |
| #52 | Paginated test history; upload UX and reconciliation | Human/PRRC. Two open regulatory risks: (a) a manual re-check can mark an upload failed although the server may still store it late; (b) the attach endpoints do not refuse uploads after finalize |
| #53 | Reliable, PHI-free push notifications | PRRC/DPO |

CI at end of day 2026-12-14: all checks green on #44, #45, #46, #47, #49,
#51, #52, #53, #54. #56 targets the #45 branch, so the `main` CI has not run
on it yet; it runs after #45 merges and #56 is retargeted to `main`.

Review state: every PR above has passed its code and security review rounds.
#52 additionally has two **blocking** findings from the regulatory review
(listed in the table above) that are not fixed yet.

### Escalated

- **#40** (tablet layout, Cube measurement pick): two paths where the app
  could pick the wrong measurement. A fix spec is with the PRRC; the PR does
  not merge until the PRRC decides. The tablet use environment is a separate
  question for the PRRC (intended use, IFU, usability file).

### Open escalations for the PRRC / DPO

These concern builds or data users may already have seen. Engineering does not
close them; each needs a decision by the PRRC or DPO.

1. **Unordered measurement pick (vigilance check).** Older Android builds
   picked a Cube measurement without a defined order, so a result shown or
   submitted may not have been the latest measurement. PRRC: assess whether
   any result a user saw was wrong.
2. **PHI in Android logcat.** Builds from 2026-03-05 up to and including
   1.1.2+4 logged Cube result rows outside debug builds (fixed in gated #44).
   DPO: assess exposure.
3. **Client-set prices.** Before the shop PR (#47), prices came from the
   client. Product/finance and PRRC/legal: check past payments.
4. **PHI in FCM pushes (GDPR Art. 33 assessment).** Earlier push
   notifications carried certificate numbers and payment amounts through FCM
   (fixed in gated #53). DPO: decide whether this is a reportable breach.
5. **"Gültig bis" on issued PDFs.** Certificates already issued say "Gültig
   bis" (validity claim). #51 changes the wording for new documents only.
   PRRC: decide on handling of issued documents.
6. **Synthetic results on web (vigilance check).** On `main`, the web build
   showed synthetic results, including a POSITIVE CRP, to real users whose
   history was empty or failed to load. PRRC: check whether any real user
   reached that screen and treat it as a possible vigilance item.

### Final security review of `main` (2026-12-14)

Static, read-only review of `origin/main` at c74196e3 (no tests run;
`gitleaks` not installed, pattern greps found no secrets). No critical
findings. `npm audit --omit=dev`: 0 critical, 0 high, 8 moderate (`uuid` via
the `firebase-admin` chain). Findings still open on `main`:

| Severity | Finding | Covered by |
|---|---|---|
| High | **Anyone can self-register as a listed, bookable doctor.** `register-account` accepts `role: DOCTOR`; the doctor profile is active immediately (`isActive @default(true)`), appears in `get-doctors`, receives bookings with patient name, gender and notes, and owns the video room. No vetting or approval. | **Not covered.** Needs a human/PRRC decision on doctor onboarding (simplest safe step: no DOCTOR role in public signup; doctors activated by an admin) |
| High | Payment amount taken from client-sent `unitPrice` | #47 |
| High | Payment completion not bound to the provider object or amount (Stripe intent reuse, PayPal order id from the body) | #47 |
| Medium | Result integrity on `submit-cube-data`: result class comes from the client, and a resubmission overwrites a COMPLETED result while the already-issued PDF keeps the old one (wrong-certificate hazard) | **Not covered.** PRRC decision on immutability after completion and device attestation |
| Medium | Android backup not disabled (`allowBackup`, no data-extraction rules); app data incl. the Cube SDK's local measurement database is eligible for cloud backup | **Not covered** |
| Medium | Backend logs `userId`, device serial and result in clear (`cube.service.ts`, `mobile-certificate.service.ts`) | **Not covered** (#44 is mobile-only) |
| Medium | No email-verification gate; 24 h JWT without revocation, no MFA; rate limits keyed on the proxy IP; Cube results in release logcat; PHI in push; no TLS in the only deploy on `main` | #45, #56, #45/#56/#49, #44, #53, #49 |
| Low | `JWT_SECRET` strength not validated; email enumeration on signup; certificate PDF written to a fixed `/tmp` path; admin questionnaire export not audit-logged; booking accepts any time; uploads buffered before the ownership check; ID photos without retention/encryption at rest (deletion in #46); NAS backend container runs as root; CI audit gate `critical` only and `pubspec.lock` not committed; "DAILY_API_KEY fehlt" in an error message; reset/verification links logged outside production | **Not covered** (PayPal return URLs, targetSdk and web security headers are covered by #47, #54, #49) |

No evidence of exploitation was found in the repository, but that cannot be
ruled out from code alone. If production data exists, review doctor accounts
and completed payments.

### Next steps (engineering, from 2026-12-15)

1. Fix the doctor self-registration finding once the onboarding decision is made.
2. Fix the two #52 blockers: never show a final "failed" while a sent upload
   may still be stored, and refuse `attach*` after `finalize-test-submission`.
3. Open small PRs for the other uncovered findings (Android backup, backend
   result logging, `JWT_SECRET` validation, reset-link logging, `/tmp` PDF path).
4. Production end-to-end smoke test once #49 is merged.
5. Flutter tests are run under a memory cap on the dev machine
   (`systemd-run --user --scope -p MemoryMax=3G flutter test`) after an
   unbounded test exhausted memory on 2026-12-14.

---

## 2026-10-07 update

### Closed / improved (engineering)

1. **Ergebnisse list and detail use the same result classifier.** A test with
   no canonical Cube class and status `PENDING` / `IN_PROGRESS` (or empty)
   shows **Ausstehend**, not clinical **Unbestimmt**. Detail previously
   mapped any empty `result` string to inconclusive. Shared mapping is
   `UserTestResult.resultKind` / `resultLabel`; detail now receives
   `status` via `CubeTestResult`. Tests:
   `test_result_badge_test.dart`, `test_result_screen_test.dart`.
2. **Display-only:** does not change Cube class parsing or backend
   `normalizeCubeResult`. Empty **completed** tests remain Unbestimmt.

### Still open (unchanged intent)

- Same open set as 2026-07-22 (PRRC, SRS/risk/usability files, claims
  language, positive/error color overlap, GDPR erasure, synthetic TestKit).

---

## 2026-07-22 update (this pass)

### Closed / improved (engineering)

1. **Flutter no longer invents POSITIVE/NEGATIVE from numeric `value`**
   (`cube_service.dart` `_determineResultString`). Missing/unknown class →
   **`INCONCLUSIVE`** (aligned with backend fail-closed). Tests updated in
   `cube_service_test.dart`.
2. **Backend prefers `resultData[].class` over client `result`**; if
   `resultData` is present but has no usable class, client POS/NEG is
   **ignored** → `INCONCLUSIVE`. New e2e cases in `submit-cube-data.e2e-spec.ts`.
3. **`CUBE_USE_TIMER` forced `true` in release builds** (`constants.dart`) so
   production cannot skip assay incubation via `.env`.
4. **Draft classification document added:**
   [`classification-draft.md`](./classification-draft.md) — IVDR primary;
   working draft **IVDR Class C** for RheumaCheck-style marker pathway;
   MDR Rule 11 **analogy Class IIa** if that regime is applied. **Still needs
   PRRC sign-off** (not CE certification).

### Still open (unchanged intent)

- Formal PRRC approval of classification + manufacturer of record.
- SRS, ISO 14971 risk file, IEC 62366 usability file, traceability matrix, PMS log.
- Certificate “Valid until” wording; telemedicine “Empfohlen” claims language.
- Positive/error color overlap; unstyled pre-consent result text.
- GDPR erasure/retention policy decision.
- Synthetic TestKit auto-create on Cube submit (traceability).

---

## 1. Scope and classification

- ✅ **Draft in-repo:** [`classification-draft.md`](./classification-draft.md)
  (2026-07-22).
- **Still open for humans:** PRRC must approve IVDR class (draft **C**) and
  whether any MDR Rule 11 (**IIa** analogy) dual-regime applies. Until signed,
  do not market “CE Class IIa/IIb certified.”

## 2. Roles

- No PRRC / software manufacturer-of-record named in-repo.
- **Gap:** add a one-pager under `docs/regulatory/` once organizationally decided.

## 3. Software lifecycle — IEC 62304

| Area | Backend | Mobile |
|---|---|---|
| Cube ingest (`submit-cube-data`) | Covered — `submit-cube-data.e2e-spec.ts` | Covered — `cube_service_test.dart` |
| Result normalization | Covered + **2026-07-22** class-authority tests | Covered + **no numeric invent**; fail closed to INCONCLUSIVE |
| `INVALID` / `INCONCLUSIVE` | Covered | Covered (badge + submit path) |
| Certificate gate POSITIVE/NEGATIVE only | Covered — `mobile-certificate.service.e2e-spec.ts` | List smoke; detail/PDF still thin |
| Unit tests under `backend/src/` | Still zero `*.spec.ts` (e2e-named tests in CI) | Stronger service/widget coverage |
| Coverage gate in CI | Not found | `flutter test`, no coverage threshold |

- **SOUP:** [`soup-list.md`](./soup-list.md) exists; Dependabot + `npm audit` in CI present (see §9).
- **Versioning / CHANGELOG:** exist; bump on regulated-surface changes (see root `CHANGELOG.md`).
- **Still open:** SRS, architecture design doc, CAPA log.

## 4. Risk management — ISO 14971

- **No formal risk management file** in-repo.
- Result path risk reduced 2026-07-22 (client thresholding removed; server authority).
- Certificate gate POSITIVE/NEGATIVE only — product decision; PRRC should confirm clinically.
- AuditLog written on login / Cube submit / certificate issue — retention/access/review process still undecided.
- Usability hazards (§5) still lack hazard-log entries.

## 5. Usability engineering — IEC 62366-1

- Positive vs error **coral color overlap** — known gap, pinned by test; design review deferred.
- Invalid vs pending gray similarity — open (labels now distinct: Ausstehend vs Ungültig / Unbestimmt).
- Pre-consent plain-text result (`test_submission_screen.dart`) — open.
- Measurement failure UX — previously assessed as clear.

## 6. Data protection and cybersecurity

- Health data in plaintext DB columns (infra encryption outside repo visibility).
- No GDPR erasure API — deferred pending legal retention decision.
- `CUBE_VERBOSE` off by default in release — closed 2026-07-02.
- Backend logs mostly metadata-level — reasonable.
- CI gitleaks / patient-upload guards — positive control.

## 7. Technical documentation and traceability

**Updated 2026-07-22:** `docs/regulatory/` is no longer empty:

| Document | Status |
|----------|--------|
| README scaffold | Present |
| gap-assessment (this file) | Present |
| soup-list.md | Present |
| questionnaire-submissions-v1.md | Present |
| **classification-draft.md** | Present (draft) |
| SRS / risk file / usability file / traceability matrix / PMS log | **Missing** |

## 8. Post-market surveillance and vigilance

- No PMS/vigilance log.
- **Corrected:** AuditLog **is** populated on login/Cube/cert (older §8 text that said “not populated” was stale). Retention and review process still open.

## 9. Change control and versioning

- CHANGELOG + version fields exist.
- **Corrected:** Dependabot config and CI `npm audit` (critical level) exist — older “none” claim was stale. SOUP list still needs periodic human refresh.

## 10. AI/agent guardrails

- `.cursor/rules/mdr-compliance.mdc` §10 Regulatory note discipline remains active.
- No in-app AI/ML result interpretation found (2026-07-22 scan).

---

## Top remaining gaps (priority)

1. **PRRC sign-off** on [`classification-draft.md`](./classification-draft.md) (IVDR C / MDR IIa analogy).
2. **Technical file population** — SRS, ISO 14971, IEC 62366, traceability, PMS.
3. **Claims language** — certificate “Valid until”; telemedicine specialty “Empfohlen”.
4. **Usability** — positive/error color; pre-consent badge.
5. **GDPR erasure** — after retention policy.
6. **Synthetic TestKit** creation on Cube submit — traceability design.

---

## Disclaimer (restated)

Produced by an AI coding agent from repository evidence only. It cannot see
contracts, QMS documents outside the repo, or Notified Body correspondence.
Treat every item as a question for a qualified PRRC — including the draft
class call in [`classification-draft.md`](./classification-draft.md).
