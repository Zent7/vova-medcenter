# AGENTS.md

This file provides guidance to AI coding assistants (Claude Code, Codex, Copilot, etc.) working in this repository.

## Project Overview

Medical center management system for two Russian clinics. Handles clients (patients), medical encounters, document generation from Word/Excel/XML templates, blank form tracking, and legacy data import from Microsoft Access.

## Development Setup

**Prerequisites**: Docker (for PostgreSQL), Python 3.11+, Node.js 20+

**Start database:**
```bash
docker compose up -d
```

**Backend** (runs on port 8000):
```bash
cd backend
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload
```

**Frontend** (runs on port 5173):
```bash
cd frontend
npm install
npm run dev
```

**Interactive API docs**: http://localhost:8000/api/v1/openapi.json  
**Document template test page**: http://localhost:8000/test-documents

## Database Migrations

```bash
cd backend
alembic upgrade head                                    # apply migrations
alembic revision --autogenerate -m "description"       # generate new migration
alembic downgrade -1                                   # roll back one step
```

Default DB: `postgresql+psycopg://medcenters:medcenters@127.0.0.1:5434/medcenters`

### Mandatory Alembic / DB Checks

For any backend, database, seed-data, API, or migration-related change, verify migration history compatibility before publishing it:

- Check whether model, seed-data, or API changes depend on new or changed database columns or tables.
- Verify that the current head revision exists and `alembic heads` shows the expected single head.
- Run `alembic upgrade head` against a clean PostgreSQL database.
- If an existing database or dump is available, verify that upgrading it to head also succeeds.
- Never delete, rename, or revert a migration file that may already have been applied to live or staging. Add a new migration to change or remove obsolete schema instead.
- For a new application image, verify that the backend container starts, migrations apply, `/api/v1/health` reports the expected `build_revision`, and the frontend image contains the expected change.
- If live infrastructure is unavailable, explicitly state that live runtime and migrations were not verified.

`Can't locate revision identified by '<revision>'` means that a database expects a migration missing from the code or image. Treat this as a migration-history compatibility failure, not a deployment-tool failure.

## Git Delivery Workflow

`main` in `Zent7/vova-medcenter` (remote `origin`) is the default branch and the single integration point — `git remote show origin` reports `HEAD branch: main`. Work is delivered by pushing to `main`, not by branches or pull requests. Feature branches are deleted once integrated, so a `codex/*` branch still present locally is finished history: never start new work on top of one, and never assume its copy of this file is current.

Before changing files, check the branch state:
```bash
git fetch origin
git status --short --branch
git branch --show-current
git rev-list --left-right --count origin/main...HEAD   # commits only on main / only here
```

A non-zero left-hand count means the checkout is behind `main`. Rebase onto `origin/main` or move to a fresh worktree before editing: a change prepared on stale history is reviewed against the wrong code and can silently revert newer work.

**Repository-owner rule: no branches, no pull requests — every change goes straight into `main`.** After implementation and proportionate verification, commit and push directly to `origin/main`. Do not create a feature branch for the work, do not open a PR in `Zent7/vova-medcenter`, and do not ask the user which branch to use. The only exceptions are an explicit request from the user for a PR, or a direct push refused by permissions or branch protection — in that case report the exact blocker and leave the work committed locally, instead of silently falling back to a branch and PR.

When the current checkout is dirty or not based on current `origin/main`, use a clean isolated worktree for integration:
```bash
git worktree add <dir> --detach origin/main
# apply or cherry-pick the change there, commit, then
git push origin HEAD:main
git worktree remove <dir>
```

Preserve the original working tree and report any local changes that remain outside `main`. If the working tree is dirty, preserve the user's changes and do not overwrite them. To commit only what a task touched while unrelated changes stay staged or modified, pass explicit paths: `git add <paths>` followed by `git commit -- <paths>`.

Every push to `main` triggers the `Publish application images` workflow, which rebuilds both images and pushes a digest-pinned deploy commit to the `deploy/vova-medcenter` branch of `ravilushqa/homelab`. Komodo deploys every push to that branch automatically. Documentation- and tooling-only changes trigger it too, so state that side effect before pushing and let the user decide whether the deployment should happen now.

After pushing `main`:

- Confirm that the remote `main` SHA matches the intended commit.
- Monitor the `Publish application images` GitHub Actions run through all jobs.
- Treat a failed or cancelled run as incomplete delivery and report the failing job and step.
- Delete obsolete remote feature branches after their commits are integrated or archived with a recovery tag.

If the user explicitly asks for a PR, check mergeability, conflicts, and status checks before handoff. The `gh` CLI is not installed on every machine used with this repository — check `gh --version` first, and without it push the branch and hand off the PR-creation URL that `git push` prints.

## GitHub Actions

The active workflow is `.github/workflows/publish-images.yml` (`Publish application images`). It runs for pushes to `main`, exceptional `codex/**` branches, and manual dispatches.

- `publish` builds backend and frontend images, tags them with the immutable source commit SHA, and pushes them to `ghcr.io/zent7`.
- `update-homelab` runs only after a successful `main` publication. It resolves both image digests, checks out `ravilushqa/homelab` at `deploy/vova-medcenter` with `HOMELAB_DEPLOY_KEY`, updates `komodo/stacks/vova-medcenter/compose.yaml`, and pushes one fast-forward commit `vova-medcenter: deploy <short-sha>` to that branch. On a rejected push it fetches, rebases, and retries up to three times; it never force-pushes.
- The `main` branch of `ravilushqa/homelab` is off-limits: never push to it and never open PRs against it. There is no homelab PR step.
- The required repository secret is `HOMELAB_DEPLOY_KEY`. A missing secret or failed homelab job blocks delivery even if both images were published.
- Workflow-level concurrency is scoped by Git ref and cancels stale in-progress runs, preventing an older push from overtaking a newer one. `update-homelab` also uses the `homelab-deploy` group without cancellation, so homelab pushes never run in parallel.

Action majors currently used and intentionally tracked: `actions/checkout@v7`, `docker/setup-buildx-action@v4`, `docker/login-action@v4`, `docker/build-push-action@v7`, and `imjasonh/setup-crane@v0.7`. Review their official releases before changing majors.

## Code Review

`.claude/agents/codex-review.md` defines a `codex-review` subagent that runs an independent review with the OpenAI Codex CLI and re-verifies every finding against the actual files before reporting it. `.claude/scripts/codex-review.sh` is the runner:

```bash
bash .claude/scripts/codex-review.sh --out <dir> --uncommitted    # working tree
bash .claude/scripts/codex-review.sh --out <dir> --base main      # checkout vs main
bash .claude/scripts/codex-review.sh --out <dir> --commit <sha>   # a single commit
```

It resolves the newest installed `codex` binary — the desktop app keeps several builds under `%LOCALAPPDATA%\OpenAI\Codex\bin\`, and the older launcher there rejects the model configured in `~/.codex/config.toml` — and writes `review.md`, `events.jsonl` and `codex.log` into `<dir>`. A review takes several minutes, so run it in the background. `codex_models_manager` warnings in `codex.log` are noise, not review failures.

Findings come back as `- [Pn] <title> — <absolute path>:<lines>`, P0 highest. Treat them as claims to check rather than conclusions: Codex line numbers drift when code moved in the diff, it flags the deliberate conventions documented in this file, and a review of a stale checkout reports problems that `main` already fixed.

## Backend Architecture

**Stack**: FastAPI + SQLAlchemy 2.0 (async-style sync sessions) + Pydantic v2 + Alembic + PostgreSQL 16

**Layer structure**:
- `app/core/config.py` — Pydantic `Settings` loaded from `.env`; SQLite is blocked by default (`ALLOW_SQLITE=true` to override for diagnostics only)
- `app/db/session.py` — `SessionLocal` factory; routes use `Depends(get_db)` to get a `Session`
- `app/models/` — SQLAlchemy ORM models; all use soft-delete (`deleted_at` column), most use `TimestampMixin` for `created_at`/`updated_at`
- `app/schemas/` — Pydantic v2 request/response schemas, separate from ORM models
- `app/services/` — business logic; route handlers call services, not ORM directly
- `app/api/v1/routes/` — one module per resource, all mounted in `app/api/router.py` under `/api/v1`

**Auth**: Passwords are hashed with argon2id (`app/core/security.py`). Legacy unsalted SHA-256 hashes still verify and are rewritten to argon2id on the next successful login (`needs_rehash`); there is no separate migration. No JWT: the token is `demo-token-<user_id>.<session_epoch>`, stored in localStorage on the frontend, and has no time expiry (sessions end only through "Выйти у всех"). Auth routes are in `app/api/v1/routes/auth.py`. Account roles are only `employee` («Сотрудник», doctor and operator in one role) and `admin`; migration `20261205_0035` disabled the built-in `chairman` account and removed its role. «Председатель» elsewhere in the code is the commission doctor specialty (`doctor_role_id == "chairman"`), not an account role.

**Key env vars** (see `.env.example`):
- `DATABASE_URL` — full SQLAlchemy URL
- `GENERATED_DOCUMENTS_DIR` — where generated files land (default `storage/generated`)
- `NTFY_URL`, `NTFY_TOPIC`, `NTFY_TOKEN` — fallback for admin notifications via ntfy (schedule and work-time changes, client name changes, deletions). An admin normally sets the ntfy server, topic and token in the app (Сотрудники → «Уведомления ntfy», table `notification_settings`, API `/notification-settings`); those win over the env vars. No topic anywhere means no notifications. There is no email/SMTP sending.

## Document Generation

The core business feature. Entry point: `app/services/document_generator.py::generate_document()`.

**Template types** (stored in `assets/templates/`):
- `.docx` — token replacement via XML manipulation of `word/document.xml` inside the zip. Tokens: `[TokenName]` or `[|TokenName|]`. Handles split tokens across XML runs and Word bookmark-based replacement. Values are XML-escaped when substituted, so free text from a chairman card may contain `&` or `<`. A line can be struck out by a marker token: the ГТО certificate's four «допущен к…» lines end with an empty-valued marker such as `[GtoAdmitTraining]`, and `_strike_unadmitted_gto_lines()` adds `<w:strike/>` to that paragraph when the paired `GtoAdmitTrainingStruck` context key is set (the chairman card unchecked the line). The ГТО chairman card (`renderGtoChairmanClassic`) and `_gto_context_overrides()` share the `gto*` field keys; `test_gto_certificate.py` checks that the two sides stay in sync.
- `.xls` — old Excel format via `xlrd`/`xlutils`. Some sheets have named handlers (e.g., `"086"`, `"Договор !"`, `"Водительская Лицевая"`); yellow-highlighted cells (`bg_index == 13`) use auto-label matching to fill values without hardcoded coordinates.
- `.xml` — simple text token replacement.

**Document context** is built in `app/services/document_context.py::build_document_context()`. It returns a `dict[str, str]` with 100+ named tokens covering client demographics, address parts, encounter details, doctor exam results, and driver license categories.

**Blank forms** (`app/services/blank_forms.py`): numbered medical certificate blanks issued from center-specific ranges. Once issued for a document, the same blank is reused if the document is regenerated. A batch can be split into packs (`blank_batch_parts`), one per operator; numbers outside every pack are taken as «Без пачки». Deleting a pack only sets `deleted_at`: its numbers become «Без пачки» but keep `batch_part_id`, so auto-pick (`_skip_used_numbers`) still follows each pack's own order, and a deleted pack's `part_no` is never reused (`next_part_numbers`). A print window that still names a deleted pack gets 409 and reloads its pack list. The pack only decides where «Найти номер» (and the replacement of a spoiled blank) takes the next number from: a number the operator types by hand is looked up without a pack, in every pack and outside them (`pickManualDriverBlank`, `/blanks/forms/exact` without `batch_part_id`; an empty series means a batch registered without a series), and choosing another pack never clears a typed or hand-checked number. The clinic asked for this in December 2026: the window demanded a pack before checking a typed number and wiped the number when the operator picked the wrong pack.

A batch's number width is exactly the digits the operator typed (`batch_number_width`): «8501» stays 8501 after its series, «000001» keeps its zeros. Until December 2026 the width was at least 6, and series 6863 with numbers 8501–8508 was stored as 6863008501–6863008508; migration `20261207_0037` rebuilt such batches that have a series (batches without a series are left alone, their zeros may have been typed). Auto-numbered batches keep width 7.

**Duplicate driver certificates** («Печать дубликата» in the ВУ print window): a lost certificate is printed again in the encounter where it was issued, front and back as usual, on a new free blank the operator finds with «Найти номер». `issue_specific_blank(duplicate_of_form_id=…)` links the new blank to the first blank of the chain (`blank_forms.duplicate_of_form_id`, so a second duplicate also points at the original); the original stays issued. The link counts only while the original is still issued to the same encounter (`duplicate_original_of`), and releasing the duplicate's number clears it. The duplicate's MIAC XML carries `isDuplicated=true` and the original's `full_number` in `duplicateId`, and the blanks history shows «Дубликат бланка N от date». The word «Дубликат» is stamped on the sheet by hand: the ВУ templates have no field for it, and adding a spec field would retire every customer copy of the template. `backend/tests/test_blank_duplicates.py` covers the rules.

**Contract text is printed as written.** `_cleanup_contract_xml()` only removes the standalone caption «Подпись». Until December 2026 it also cut the director's name ("Баронина Виктора Евгеньевича", "Баронин Виктор Евгеньевич") and "подпись" inside words («своей подписью» printed as «своей ю»); the clinic wants the name. `test_contract_director_name.py` guards it.

**The СЭМД-196 certificate prints from its chairman card.** «СЭМД-196.жен_шаблон.docx» and «СЭМД-196.муж_шаблон.docx» used to carry the past illnesses, the doctors' conclusions with fixed surnames, the studies and «Годна к поступлению» as text. Since December 2026 the chairman card `renderSemd196ChairmanClassic` (form type `semt196`) has a field for each line, and each field `semd196X` prints into its own token `[Semd196X]` (`_semd196_context_overrides`). A field that is absent prints the blank's text (`semd196_default_fields`, mirrored in the card's `SEMD196_*` constants: «здоров/здорова», «Годен/Годна» by sex); a cleared field prints nothing, and empty dates and lab values leave non-breaking spaces to write in by hand. Doctor names print as «Фамилия И.О.»; an empty name falls back to the encounter's doctor. The gynecologist row exists only in the female blank and card. The blank also matches the 086 static doctor replacement (`_replace_certificate_086_static_doctor_names`), so the СЭМД overrides set the `Certificate086*Doctor` keys to the same short names. A centre's own uploaded copy of these blanks is not retired: it keeps its old text until the centre re-downloads and edits the new blank. `test_semd196_chairman_card.py` covers it.

**The 342н certificate numbers its ВК protocol.** «Справка_342н_псих_освид.xls» (sheet «Проф2») had the text «Проф2 4993» after «Протокол ВК №», so every certificate carried the same number until December 2026. That cell is now the last legacy field `protocol_number` («Номер протокола»), filled with a sequential number per centre (`_next_sequential_document_number`, as the ЛМК certificate, starting from 1); reprinting the same encounter keeps its number. A centre's own copy that still has «Проф2 NNNN» gets the marker on that cell instead of being retired: at startup `add_protocol_number_to_prof2_copies()` runs before `retire_outdated_template_overrides()` and keeps the previous file as `*.before-protocol-number-<time>`, and an upload on «Шаблоны» is upgraded the same way (`prof2_copy_with_protocol_marker`). The BIFF marker writer behind `scripts/add_legacy_xls_markers.py` lives in `app/services/xls_marker_writer.py`. `test_prof2_protocol_number.py` covers it.

**Generated files** are recorded in `generated_documents` table and stored on disk. Contract templates go into `storage/generated/contracts/`.

**One file for the templates page and for printing.** The customer edits templates by downloading them on the «Шаблоны» page and uploading a copy, which lands in the folder of the current center, `DOCUMENT_TEMPLATE_OVERRIDES_DIR/center-<centers.id>/`, and overrides the bundled file for that center only. `template_catalog.resolve_template_file(template, center_id)` picks that copy first, and both the download route and `generate_document()` (center from `encounter.center_id`; clients have no center, so a print without an encounter takes the bundled file) go through it — never read `DocumentTemplate.file_path` directly, it is only a cached fallback, and it always holds the bundled path: the catalog row is shared by all centers, so upload/reset must not rewrite it. The template routes (`/templates`, `/file`, `/replace`, `/reset`, `/refresh`) take `center_id`; a non-admin can only name one of their own centers, main or extra (`User.work_centers`; 403 otherwise; without `center_id` the main one is used), an admin must name one for `replace`/`reset`, and the frontend passes `resolveWorkspaceCenterId()` and reloads the list in `switchWorkspaceCenter()`. Each center's folder lives on its own: a copy, an upload, a reset and `retire_outdated_template_overrides()` never touch another center's folder. Before the split all centers shared the flat storage root; at startup `split_shared_template_overrides()` (called from `init_db` after the centers are seeded) copies every such file into every center's folder and moves the originals to `_shared-before-split/`, which nothing reads. A center without a folder prints the bundled templates, so a new center needs no setup. Free-layout XLS templates (`NEW_XLS_TEMPLATE_SPECS`, `LEGACY_XLS_TEMPLATE_SPECS`) are printed by copying the file and patching bytes in place; never re-save a generated free-layout file through `xlutils`/`xlwt`, which drops the print area, orientation, margins, scale and headers the customer set. Legacy specs compute field values on the bundled file, whose `source_cell`s the fill code writes, and only patch them into the customer's copy by marker: in a re-laid-out copy those cells can sit inside a merge (xlutils skips it and the values workbook breaks) or carry a General format (dates print as serial numbers). So when a bundled legacy template changes layout, move its `source_cell`s and the fill coordinates with it. When a spec gains a field, customer copies without its marker are renamed to `*.retired-<timestamp>` in every center folder at startup (`retire_outdated_template_overrides()`) instead of being swapped for the bundled file at print time. When a spec loses a field, move its cells to `retired_cells` and keep them in `dynamic_cells`: the hidden markers of the other fields are numbered by their position in `dynamic_cells`, so removing an entry breaks every customer copy. A retired cell may lack its marker in an upload, and printing clears the marker wherever an old copy still has it.

**Per-center starting sets.** Blanks the customer has already redone for a centre (its requisites in the headers, the contract) live in the repository under `assets/templates/Centers/<centre code>/` (`center-a`, `center-b`, `center-c` as in `WORKSPACE_CENTERS`), under the same file names as the bundled templates. At startup `seed_center_template_defaults()` copies each file once into that centre's `center-<id>` override folder, before `retire_outdated_template_overrides()`, so the centre prints it and the «Шаблоны» page shows it as the centre's own copy. Per file it is a one-time placement recorded in `.seeded-defaults.json` in the centre folder: a copy the centre already has is never overwritten (except a leftover of the shared-versions split: a file byte-identical to its original in `_shared-before-split` was never edited by the centre, so the set replaces it), a file removed afterwards does not come back, and a copy the customer has not touched takes the new version when the set changes in the repository. A blank the set no longer carries is listed in `RETIRED_CENTER_SET_FILES` (`template_catalog.py`): at startup its copy in that centre's folder is renamed to `*.retired-<time>` and the centre prints the bundled blank. «Вернуть исходный» restores the centre's set file (`restore_center_template_default()`), not the shared bundled blank with another centre's requisites. A new or changed file in a set must keep the exact catalog file name (a Latin `C` for a Cyrillic `С` makes a file nobody picks up) and pass the checks of `retire_outdated_template_overrides()`; `test_center_template_defaults.py` guards both, and `test_driver_blank_halves.py` checks that every field of every free-layout copy lands on paper.

**Contract copies get the sex attributes.** A centre's own contract copy (`center-<id>/*договор*.docx`) uploaded before the attributes `[CitizenCalc]`, `[NotifiedCalc]`, `[AcquaintedCalc]`, `[RegisteredCalc]`/`[RegisteredCalcCap]`, `[ClientNamedForm]` existed holds the words as text («гражданка», «уведомлен(а)»), and the set never replaces an edited copy. At startup, after `retire_outdated_template_overrides()`, `convert_center_contract_copies_to_attributes()` (`document_generator.py`) rewrites those words into the attributes in place and keeps the previous file as `*.before-attributes-<time>`; a copy without such words is left alone. Printing still fixes the words in any copy that has them. `test_contract_copy_attributes.py` covers it.

**Two-part blanks print both halves.** The driver certificate (ВУ: `водительская лицевая.xls`, `водительская обратн ст.xls`), the tractor certificate 071у and the ГИМС certificate are pre-printed A4 landscape blanks with two parts side by side, and both parts are filled with the same data. The right half is part of the blank, not a duplicate copy: never clear it, hide its columns or cut it out of the print area. In August 2026 it was taken for a duplicate and hidden, and for a month the certificate came out half-filled while the customer's template edits could not bring it back. `backend/tests/test_driver_blank_halves.py` guards this and also checks that every field of every bundled free-layout template lies inside the print area, in a visible row and column.

**The customer prints from Excel 2021.** Excel lays columns and rows out on paper from the workbook font: the first FONT record, or the theme font when the Normal style uses one. Every workbook of the customer's old program uses Arial Cyr 10 with the default Office theme, and its theme-font cells are Calibri. A workbook saved in Microsoft 365 carries the Office 2023 theme with Aptos Narrow, which Excel 2021 does not have: it substitutes Arial, and the blank prints about 10% wider and spills onto a second sheet. Even with Aptos installed the print is 2% wider and 8% taller than the customer's, and Excel prints theme-font cells by the name in their FONT record, so they stay Aptos. Every free-layout print therefore restores the customer's fonts in place (`_use_customer_xls_fonts`): Arial Cyr 10 (Arial 10 in ЛМК) as the workbook font, Calibri instead of Aptos in cells, the default theme. The bundled templates carry the same fonts, and both template extraction scripts in `backend/scripts` apply the function to their output, because the Excel on the development machine is Microsoft 365. `backend/tests/test_xls_customer_fonts.py` guards this. To check a blank against the customer's workbook, export both to PDF through Excel and compare text coordinates: after the fix they match to the point where the page setup is the same.

## Printing Through PDF

Where a workstation has no print agent, a document opens for manual printing (`openGeneratedDocumentDirectly()` in `app.js`). The contract always opens there as a PDF in the browser (`GET /documents/generated/{file}/pdf`, LibreOffice in the backend image; nothing is kept on disk). Since December 2026 the ГИМС certificate and both sides of the driver certificate can take the same path as a trial: the admin switches each on or off in «Сотрудники» → «Печать через PDF» (`/print-settings`, table `print_settings`, migration `20261213_0039`; GET for every employee, PUT admin-only). Without a saved row ГИМС goes through PDF and the driver certificate does not. Switching one off is the rollback: that certificate prints as before, with no deployment. The frontend recognises them by the generated file name (`PDF_CERTIFICATE_FILE_PREFIXES`) and re-reads the settings before each such print. Every other generated Word or Excel document (086, выписки, анкеты, 071у and the rest) goes through PDF too, under the third switch «Остальные документы Word и Excel через PDF» (`pdf_other`, migration `20261214_0040`, on by default and when the settings fail to load; a PUT without `pdf_other` from an old tab keeps the stored value). The clinic asked for it in December 2026: Word and Excel opened each document in a new tab, and the tabs piled up.

- The PDF is always shown over the program in the same tab (`openPdfPrintOverlay`), with «Печать» and «Закрыть», and the print dialog opens at once. The «Документ формируется» tab that a print button opens before the document is built is closed as soon as the PDF arrives. If the PDF fails, the document opens as before in that tab, and a Word/Excel tab still closes itself after `OFFICE_DOCUMENT_TAB_CLOSE_SECONDS`.
- Excel documents get the 100 % scale hint (`PDF_BLANK_PRINT_HINT`). A pre-printed blank switched to PDF this way (071у and others) must still be checked on plain paper laid over a real blank; if one does not fit, switch «Остальные документы» off.

- LibreOffice reuses one profile per conversion slot (two slots) instead of building a profile for every conversion; a failed conversion deletes its slot's profile.
- Each slot keeps LibreOffice running (`app/services/office_worker.py`, started with the system `/usr/bin/python3`, which has `uno` from `python3-uno`; `OFFICE_WORKER_PYTHON` names another interpreter, `off` disables it). The contract then takes about 0.2 s instead of 0.5–0.7 s for a fresh LibreOffice. If the worker cannot start, hangs or fails on a document, it is stopped and the document is converted by a one-off `soffice --convert-to` as before, so printing never depends on the worker. `/api/v1/health` reports `pdf_engine` (`libreoffice-worker`, or `libreoffice-per-document: reason`) and `pdf_warm_conversion_ms`, the contract's conversion time on the running LibreOffice measured at startup.
- The contract print path does not wait for anything it does not need: «Договор» and «ОК + договор» save the visit once (`visitSynced`), and the journal and blank lists are refreshed in the background (`deferRefresh`) while the PDF is already being built.
- Before converting an `.xls`, the temporary copy is prepared to print as Excel does (`app/services/xls_pdf_layout.py`): «fit to page» becomes the fixed scale Excel would choose for the whole print area (LibreOffice drops the empty rows at the bottom and picks a larger scale: 91 % instead of 87 % for ГИМС), and formulas whose cached result is empty become spaces (LibreOffice recalculates the reference to an empty cell and printed «0» at the top of ГИМС and the driver front). Only fixed-length records are patched in the copy; the generated file is untouched.
- The copy's left and top margins are raised to the printer's unprintable edge (`XLS_PDF_PRINTER_MARGIN_MM`, default 4.5 mm — where the clinic's Excel starts the sheet in its own PDF export; `0` turns it off). The ВУ, tractor and ГИМС blanks have a 0 left and 1 mm top margin; Excel cannot print there and lays the sheet from the printer's edge, while a PDF printed from the browser at 100 % starts at the paper edge. In December 2026 the ВУ back from PDF came out 4–5 mm left of the blank's boxes («Не установлено» on the frame line). The fit-to-page scale is frozen first, from the template's own margins, so the raise only moves the sheet. Right and bottom margins stay: a raised right margin pushed the last column of the ВУ front onto a second page. Excel exports to PDF on a machine with a PDF printer have no such edge, so comparing those exports does not show this shift.
- Every PDF is finished in `app/services/pdf_pages.py` (pypdf): blank pages at the end are dropped — pages with no text and no image, even if they carry lines (the contract is one table two pages high; LibreOffice put the empty paragraph after it, or the tail of the table frame when the client's name wraps, on a third sheet), and the contract (a file in `generated/contracts/`, `fit_to_printer=True`) is shrunk to the page centre so its 4 mm margins become `PDF_CONTRACT_SAFE_MARGIN_MM` (default 6 mm, about 98 %): printed from the browser at 100 % its top line was cut by the printer's unprintable edge. Blanks are never shrunk. If finishing fails, the PDF is served as LibreOffice built it. In December 2026 the clinic's MFP also had «Конверт DL» as its default paper, which Chrome uses for a PDF; that is fixed in the printer's Windows settings, not in the program.
- `backend/fontconfig/60-customer-cyr-fonts.conf` maps «Arial Cyr» to Liberation Sans in the image, otherwise LibreOffice lays the blanks out in an unrelated font.
- `/api/v1/health` reports `pdf_conversion` (Word) and `pdf_conversion_excel` (Excel) from the startup self-check.
- The copy's rows and columns are laid on Excel's print grid (`snap_grid_to_excel_print`). Excel prints in screen pixels: a row height is rounded to whole pixels (15 twips) and each pixel prints as 0.7235 pt, not 0.75 (`XLS_PDF_EXCEL_ROW_PT_PER_PX`); a column width is rounded to whole pixels of a 7-pixel digit, and each pixel prints as 0.789 pt, which on average equals LibreOffice's own column width. LibreOffice prints rows exactly as stored, so in December 2026 the ВУ front and back from PDF were 3.5 % taller than Excel's: fields drifted down up to 5 mm towards the bottom of the blank and up to 2 mm right towards the right edge. Both factors were measured on the clinic's own Excel PDF export of the ВУ sides; after the change the blank's lines land within 0.1 mm and text within 0.8 mm of Excel's. Every row gets the custom-height flag so LibreOffice does not re-fit it to its font. A new blank through PDF must still be checked on plain paper laid over a real blank, with the browser's print scale at 100 %.

## Silent Printing (Print Queue)

Generated documents print without a dialog through a server queue and a Windows agent on the workstation (`print_agent/`, see its README).

- The agent only calls out to the server (`/api/v1/print-agent/*`, header `X-Print-Agent-Token`). The server never connects to a workstation, and the browser never calls `localhost`.
- **A job goes only to the agent of the computer where «Печать» was pressed.** Each PC chooses its agent once in the program: the «Печать: …» button in the menu bar (`openPrintTargetDialog()` in `print-agents.js`, list from `GET /api/v1/print-jobs/agents`, choice in `localStorage` key `silentPrint.target`, kept across sign-outs because it belongs to the PC). Until a PC chooses, documents open for manual printing. On 3 December 2026 one blank went through a printer twice with two clients' documents, because any agent of the centre took any job and a queued job never expired; do not bring back "any agent of the centre".
- `POST /api/v1/print-jobs` takes `file_name` and `agent_id` and returns 409 with the reason when no agent is chosen, the agent is revoked or prints another centre, has not sent a heartbeat in the last 60 s (`AGENT_ONLINE_WINDOW`), or has not confirmed a document it downloaded more than 60 s ago (`PRINTING_STUCK_AFTER`: a new job would come out right behind the stuck one, on the blank inserted for the next print). The frontend then opens the document for manual printing and shows the reason.
- Job states: `queued` → `claimed` (agent took it) → `printing` (agent downloaded the file) → `done` or `failed`; `cancelled` by the program. A job not claimed within 90 s (`QUEUE_TIMEOUT`) or not downloaded within 30 s of the claim (`FILE_TIMEOUT`) fails and is never given out. Their sum equals the 120 s the frontend waits (`SILENT_PRINT_WAIT_MS`), so a document the program opened for manual printing can no longer reach the agent. Keep the three numbers in step; `test_print_queue.py` checks it.
- The agent downloads the file through a print ticket bound to the job (`issue_print_ticket(..., print_job_id=...)`, same `/api/v1/documents/print-ticket/` path). The first GET moves the job to `printing` (`begin_job_printing`); a cancelled, expired or already downloaded job gets 410. The server enforces this, so agents of any version obey it.
- A job can be cancelled while `queued` or `claimed`; `printing` cannot (409: the document is at the printer). A `printing` job that is never reported fails after 5 minutes (`CLAIM_TIMEOUT`) with `NO_RESULT_ERROR`, and the API marks it `result_unknown`: the document may have printed. Jobs are never resent.
- Frontend entry point: `printGeneratedDocumentDirectly()` in `frontend/public/demo/app.js`. It resolves to `printed`, `opened` (manual fallback) or `pending`. `pending` means the agent downloaded the document but never confirmed it: the document is not opened again, the operator checks the printer and the Windows print queue, the turnover is not confirmed automatically, and the driver result windows warn before «Нет» (`renderUnconfirmedPrintWarning`).
- Agent 2.1 reports a dry run (`--dry-run`) as not printed, so the program opens the document; a cleanup error after `PrintOut` (closing Word or Excel) is logged and does not turn a printed document into a failure. The exe on clinic PCs is rebuilt by hand (`print_agent/build-exe.ps1`).
- Agent tokens: `python scripts/create_print_agent.py --name ... --center center-a --printer ...`, run in `backend/`, prints the token once; the database keeps only its SHA-256. `--list` and `--revoke ID` manage agents. The admin page «Печатные агенты» does the same.
- Migration `20261119_0031` creates `print_agents` and `print_jobs`. On an empty database the first migration already creates every table from the current models (`Base.metadata.create_all`), so a migration that adds tables must check for existing tables and indexes first, as `20261119_0031` does. Job statuses are plain strings: `printing` needed no migration.

## Frontend Architecture

**Stack**: Vite serving the approved delivery demo UI.

The only active frontend interface is the client-approved demo in `frontend/public/demo/`.

Important paths:
- `/` redirects to `/demo/index.html`
- `/demo/index.html` is the delivery UI that should be shown to reviewers and clients
- `frontend/src/` was intentionally removed to avoid shipping two different interfaces

Do not reintroduce a second React UI unless the delivery demo is first ported into that frontend shell.

### Asset cache versions

`frontend/public/demo/index.html` loads every script and stylesheet with a manual
cache-busting query, for example `./app.js?v=20260823-profosmotr-print-scope-v1`.
Browsers keep the previously cached file until that token changes.

**Whenever a file under `frontend/public/demo/` changes, bump its `?v=` token in the
same commit.** Without the bump the change is published and deployed but never
reaches the browser, so the old behaviour — including the old error — persists and
the fix looks like it did not work.

## Live Site Delivery

The live demo is maintained through the automated image and homelab workflow:

- Live demo: https://vova-medcenter.ravil.space/demo/index.html

Default workflow for site changes:

- Publish verified site/demo changes directly to `main` unless the user explicitly requests local-only work.
- Make the change in this repository, usually under `frontend/public/demo/` for UI behavior and styling.
- Verify locally with the relevant checks for the touched files.
- Let `Publish application images` publish immutable images and push the digest-pinned deploy commit to `deploy/vova-medcenter` in `ravilushqa/homelab`.
- Verify the application workflow run and that `deploy/vova-medcenter` gained exactly one fast-forward commit for the pushed SHA.
- Do not claim the live site is updated until `https://vova-medcenter.ravil.space/api/v1/health` and `https://vova-medcenter.ravil.space/build.json` both report the pushed SHA as `build_revision`.
- Report whether the change is local-only, in `main`, published as images, pushed to the homelab deploy branch, or verified live.

## Utility Scripts

Located in `backend/scripts/`, run directly with Python (not as package modules):

- `import_legacy_mdb.py` — import from Access `.mdb` via `pyodbc` (Windows only)
- `import_legacy_excel.py` — import from client Excel exports
- `audit_all_document_templates.py` — scan all templates for unknown tokens
- `scan_document_tokens.py` — extract all tokens from a template file
- `runtime_api_smoke_check.py` — quick health check against a running backend
- `create_print_agent.py` — issue, list or revoke the print agent tokens of workstations (see Silent Printing)
- `add_legacy_xls_markers.py` — write the missing field markers of a legacy XLS spec into a template file without Excel (edits the BIFF stream in place, keeps the customer's page setup); used for the chairman fields of «Выписка из Амб карты (профа).xls»
- `build_client_import_template.py` — rebuild `frontend/public/demo/client-import-template.xlsx`, the Excel file employers fill in for the client import; its headers must stay in sync with `CLIENT_IMPORT_HEADERS` in `app/api/v1/routes/imports.py`

## Domain Model Key Relationships

```
Client → Encounter (many) → EncounterService (many) → Service
                           → DoctorExam (many)        (doctor_role_id is a string key like "therapist")
                           → GeneratedDocument (many) → DocumentTemplate
                           → Payment (many)
                           → MedicalRecord → MedicalRecordEntry
Client → BlankForm (many, issued per encounter/center)
Center → CertificateNumberRange (many)
```

`doctor_role_id` in `DoctorExam` is a freeform string key used to look up exams by specialty (e.g., `"therapist"`, `"ophthalmologist"`, `"psychiatrist-narcologist"`). These keys also appear in `_xls_auto_marker_values` and `_exam_map` in the document generator.

