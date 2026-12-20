# 통합 운영: 빛의 건축 (2026-12-20)

Canonical public site: https://remona8787.github.io/
Canonical editable branch: `source`. The archive action assembles the published `main` from `source` and verified `data/site-data`. Never hand-edit main: generated files are replaced by the next deployment.
Existing account, saved collections, site configuration and photo-rights policy stay on this repository. The old ChatGPT Site is a legacy entry point only; it is no longer an independently collected archive.

## Reconciliation
Compared the two published snapshots (GitHub 20261220T033345Z-51f3f250, 1,031 records; Sites 20261121T121415Z-79e4bbdc, 421 records). 402 same IDs; 19 Sites-only IDs. The current GitHub snapshot is the base. Do not overwrite it with older data.

| Legacy ID | Disposition |
|---|---|
| CAT-0CJWSQQ | REG-CA-0801 |
| CAT-0E9IS5H | REG-CA-0802 |
| CAT-0P94H7P | REG-CA-0803 |
| CAT-1B947PC | REG-CH-0801 |
| ED-duisburg-jonathan-park-light-installation | REG-DE-0801 |
| ED-westfriedhof-light-installation | REG-DE-0802 |
| Q11235188 | REG-JP-0801 |
| Q131056829 | REG-US-0801 |
| Q24033655 | REG-NL-0801 |
| Q27050503 | REG-DE-0803 |
| Q55129789 | REG-NL-0802 |
| ED-kimono-forest | Already Q140069746 |
| Q11268015 | Already REG-JP-0006 |
| Q17143958 | Already REG-FI-0001 |
| CAT-1MMV066 | Keep explicit 2026-12-04 hide decision |
| Q55122717 | Keep explicit 2026-11-11 hide decision |
| Q1237691 | Hold: building / event illumination, not an independently verified artwork |
| Q55234316 | Hold: more independent evidence required |
| Q85870242 | Hold: theatre venue name is not evidence of a light artwork |

11 official-source records added to registry for next validated collection, one confirmed municipal official source restored to Q28648698. The retired Kaurimodules URL redirects to unrelated content and was not restored. Language-only Wikipedia link differences are not treated as cases. No unverified photo, dates, coordinates or visitor status copied. The pipeline continues to enforce duplicate, source and image-rights checks. Historical examples are marked in summaries; no current visitability inferred.

## Routine
GitHub Actions `archive.yml` collects every six hours with catch-up and performs build, deploy, and live verification. Keep its schedule; this exceeds the daily minimum. Maintain one additional daily editorial search for official publications, city/tourism sites, festival announcements, art institution records and sources omitted by APIs. Use checked dates and confidence A/B under `editorial/registry/`; deduplicate against all published index rows, registry and hide/merge decisions. Use no invented coordinates, event dates, or image rights. Commit with [collect] to source when validated. No-change days need no extra deploy. Verify action runs, `deploy.json`, `data/manifest.json`, and live UI. Never copy internal data or credentials into the public directory.
