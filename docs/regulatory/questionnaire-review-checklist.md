# RheumaCheck V04 questionnaire catalogue: review checklist

**Status:** template for the medical, methodological, privacy and regulatory
review. Nothing in this file approves the catalogue. Created 2026-12-14.

**Subject of review:**
[`backend/data/questionnaires/rheumacheck_questionnaires_v04.public.json`](../../backend/data/questionnaires/rheumacheck_questionnaires_v04.public.json)
(package `rheumacheck-questionnaires`, `packageVersion` `3.0.0-internal-review.20261007`,
locale `de-DE`, package and module status
`INTERNAL_REVIEW_DRAFT_NOT_MEDICALLY_OR_REGULATORILY_APPROVED`).

This checklist refers to modules, sections and item IDs only. It does not copy
question text, options or help texts. Reviewers read the wording in the JSON
file itself (or in the 47-page PDF referenced in
[`FACHLICHE_PRUEFPUNKTE_V04.md`](./FACHLICHE_PRUEFPUNKTE_V04.md)).

Related: [`questionnaire-submissions-v1.md`](./questionnaire-submissions-v1.md)
(engineering regulatory note, failure modes, test evidence) and
[`FACHLICHE_PRUEFPUNKTE_V04.md`](./FACHLICHE_PRUEFPUNKTE_V04.md) (open
content decisions).

> Engineering changes to this catalogue are out of scope for code PRs. A
> content change produces a new `packageVersion` and `itemVersion` values and
> a new row in the sign-off table below. It is never made quietly in JSON,
> demo or PDF.

---

## 0. How to use

1. Each reviewer role works through the sections that apply (see the role
   column in section 7).
2. Record findings per item ID in a separate findings list (ticket or
   spreadsheet), not in the JSON file.
3. Tick a box only when the item has been checked against the exact
   `packageVersion` named in the sign-off table.
4. A box that cannot be ticked becomes an open finding with an owner.

## 1. Catalogue-wide checks

- [ ] Intended purpose of each module matches
      [`FACHLICHE_PRUEFPUNKTE_V04.md`](./FACHLICHE_PRUEFPUNKTE_V04.md)
      ("Was die vier Module leisten sollen") and the package `scope` field.
- [ ] No item, help text, section intro or completion page states or implies
      a diagnosis, risk score, triage level or treatment recommendation.
- [ ] No item feeds a booking, referral or result display. (Engineering states
      it does not; confirm against the intended purpose. If it ever does, this
      is a classification question for the PRRC.)
- [ ] Item count matches the documented catalogue: 171 IDs (A 45, B 34,
      C 47 plus CFU 8, D 37).
- [ ] Every item has `itemVersion`, `responseContract` and, where options
      exist, stable `optionCodes`. Codes, not labels, are what is stored.
- [ ] Each `visibilityRule` (branching) is clinically intended. Hidden
      answers are pruned on save (engineering control, see
      `questionnaire-submissions-v1.md`).
- [ ] `exclusiveOptions` (for example "none of the above") are explicit
      where needed and absent where not.
- [ ] `required` flags are justified. A required item that does not apply
      to the respondent is a methodological risk (see C03 to C05 below).
- [ ] Recall periods (`recallPeriodProposal` and in-text periods) are
      consistent within a module.
- [ ] Scales: anchors, direction and the meaning of the end points are
      consistent (`scale_0_10`, `scale_1_5`, `scale_agree`). No sum or
      total score is computed (engineering control); confirm none is
      intended without a validated instrument.
- [ ] Free-text items (`textarea`): A42, B27, B32, C21, C40, C41, C42,
      CFU08, D28, D31, D33. Each one is necessary, has a prompt that does not
      invite identifying data, and has a defined handling for safety-relevant
      content entered as free text.
- [ ] Language: plain German at an appropriate reading level for the
      audience; gender-inclusive form used consistently; no unexplained
      abbreviations.
- [ ] English or other translations: none exist for the questionnaire
      content. Any translation needs this review again (CLAUDE.md rule).

## 2. Per-module checks

### Module A (`RC-A`, 7 sections A-S01 to A-S07, 45 items, patient self-report before the test)

- [ ] Audience and scope: adults only; RA focus versus broader inflammatory
      rheumatic disease decided (open in `FACHLICHE_PRUEFPUNKTE_V04.md`).
- [ ] Safety route: items that may reveal urgent symptoms have a defined,
      reviewed response (what the app shows, who is informed). If none is
      intended, the screens must not suggest that answers are monitored.
- [ ] Body map item (`bodymap_multi`): regions and laterality are
      unambiguous.
- [ ] Laboratory and medication details (`lab_multi`,
      `multi_with_detail`): structure decided; no free-form units that could
      be misread.
- [ ] Pain and function scales (`scale_0_10`) start unanswered and are never
      stored as 0 by default (engineering control, widget test exists).
- [ ] Review item at the end (`review` type): shows only the respondent's
      own answers; wording states that it is not an assessment.

### Module B (`RC-B`, 5 sections B-S01 to B-S05, 34 items, professional view of the current care path)

- [ ] Professional audience only; role boundary enforced (engineering
      control, e2e test exists).
- [ ] Remembered typical waiting times are not presented or later analysed
      as evidence of effect. Case collective, time origins and endpoints are
      aligned with the study protocol (open).
- [ ] Ranking items (`rank_top3`, `rank_top5`) and the matrix item have a
      clear instruction and a defined handling for "not applicable".

### Module C (`RC-C`, 7 sections C-S01 to C-S07, 47 items plus follow-up CFU01 to CFU08 in C-S07, patient experience after use)

- [ ] Exposure is captured before experience items: seen only, self-used,
      actual sampling, result viewed, save and back navigation tried
      (`FACHLICHE_PRUEFPUNKTE_V04.md`).
- [ ] **Open decision C03 to C05:** currently always shown and required. Decide
      whether they depend on actual self-use (C43). Unknown exposure is not
      use. Missing states must not be coded as duration 0 or as successful
      use.
- [ ] Agreement items (`scale_agree`, 25 items): no SUS or total score is
      derived from adapted items unless validated.
- [ ] C34 (agreement item in C-S06) and any item touching data handling or
      trust: wording does not replace or paraphrase the consent text.
- [ ] Follow-up CFU01 to CFU08: timing, reference unit, invitation and
      consent are not decided. No historic "4 to 8 weeks" presented as decided.
      Server refuses CFU answers without assignment (engineering control).

### Module D (`RC-D`, 5 sections D-S01 to D-S05, 37 items, professional requirements and implementability)

- [ ] Expectation items are separated from observations in an actual pilot.
- [ ] Positive opinions are not presented as evidence of clinical
      effectiveness or regulatory acceptability.
- [ ] **Open decision D11:** stored value and visible help text differ
      (see `questionnaire-submissions-v1.md`, failure-mode table). Content
      owner to decide the single label.
- [ ] The `version`-type item records which app or demo version the
      professional saw; the value list is maintained.

## 3. Wording risks (IEC 62366-1 use-error view)

Check each module for the following. Record the item ID for every hit.

- [ ] Wording that could be read as the app assessing the respondent
      ("your risk", "suspected", "likely", "recommended", "you should").
- [ ] Wording that could be read as monitoring or follow-up by a clinician
      when none exists.
- [ ] Double negatives, double-barrelled questions, or options that overlap.
- [ ] Missing "don't know" or "not applicable" options where a forced answer
      would produce false data.
- [ ] Section intros and help texts that add claims not present in the
      intended purpose.
- [ ] Completion page: states that it is neither an assessment nor a diagnosis
      and shows no score (engineering control; wording still to be reviewed).
- [ ] Consistency with the in-app result and doctor screens, which no longer
      use "Empfohlen" wording (see `CHANGELOG.md`, regulated result UX).

## 4. Consent text

The in-app consent checkbox is the l10n key `questConsentCheckbox` (with
`questConsentRequired` as the validation message) in
`frontend/mobile/hdx_mobile/lib/l10n/app_de.arb` and `app_en.arb`. The
server requires `consentStatus: yes` for patient modules.

- [ ] DPO reviewed the consent wording: purpose, legal basis (GDPR Art. 9(2)),
      controller, recipients, retention, withdrawal, and that consent is
      separate from terms of use.
- [ ] Consent covers each patient module that is actually collected (A, C,
      CFU) and the study context (protocol not yet read, see
      `FACHLICHE_PRUEFPUNKTE_V04.md`).
- [ ] Withdrawal path exists and is described. (Platform-wide GDPR erasure is
      an open gap in `gap-assessment.md` §6.)
- [ ] Decision recorded on submissions made before consent was enforced
      (open DPO and PRRC question in `questionnaire-submissions-v1.md`).
- [ ] Professional modules (B, D): decide whether a separate information or
      consent text is required.

## 5. Data minimisation

- [ ] Each item has a documented purpose tied to a study endpoint or a
      usability question. Items without a purpose are removed.
- [ ] No direct identifiers are requested in items or free text prompts.
- [ ] Special-category data (health, medication, laboratory values) is
      limited to what the study protocol needs.
- [ ] Free-text items are justified individually (list in section 1).
- [ ] Retention period and access roles for `QuestionnaireSubmission` rows
      are decided (admin JSON export exists; no CSV or FHIR export).
- [ ] Synthetic data only in demos, fixtures and reviews. The demo build never
      calls the server for questionnaire data (engineering control).

## 6. Versioning rules

- [ ] Any change to text, options, codes, required flag, visibility rule or
      response contract increments the item's `itemVersion`.
- [ ] Any released change increments `packageVersion`. The suffix
      `internal-review` is removed only after all sign-offs in section 7.
- [ ] Stored submissions keep the moduleVersion prefix (`v04:`); a new
      catalogue version gets its own prefix so old and new answers are not
      mixed in analysis.
- [ ] The `status` field changes from
      `INTERNAL_REVIEW_DRAFT_NOT_MEDICALLY_OR_REGULATORILY_APPROVED` only in a
      reviewed PR that references the completed sign-off row.
- [ ] The PDF, the JSON file and the web or app rendering are compared item
      by item for the signed version.

## 7. Sign-off record

One row per reviewer role per `packageVersion`. Names are entered by the
reviewers themselves; an AI agent never fills this table.

| packageVersion | Role | Scope reviewed (sections of this checklist) | Name | Date | Decision (approved / approved with findings / rejected) | Findings reference |
| --- | --- | --- | --- | --- | --- | --- |
| 3.0.0-internal-review.20261007 | Clinical content owner (rheumatology) | 1, 2, 3 | | | | |
| 3.0.0-internal-review.20261007 | Methodology (study design, COSMIN) | 1, 2, 6 | | | | |
| 3.0.0-internal-review.20261007 | Usability (IEC 62366-1) | 3 | | | | |
| 3.0.0-internal-review.20261007 | Data protection officer | 4, 5 | | | | |
| 3.0.0-internal-review.20261007 | PRRC (intended purpose, classification impact) | 1, 2, 3, 6 | | | | |
| 3.0.0-internal-review.20261007 | Engineering (rendering matches JSON and PDF) | 1, 6 | | | | |

## Disclaimer

Prepared by an AI coding agent from repository files. It is a checklist, not
a review result, and it makes no statement about clinical validity,
classification or CE status.
