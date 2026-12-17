# PhotoGallery

English | [中文](README.zh-CN.md)

A private photo library that runs on Cloudflare's free plan, modeled on the iPhone Photos app. Your photos stay in your own R2 bucket, and the web app can be added to your phone's home screen and used like a native app.

- **Library**: browse by day, month and year with pinch-to-zoom grids; the viewer handles Live Photos, video, maps and EXIF; favorite, archive, delete, change date and location
- **Collections**: albums, pinned, Recent Days, People, Trips, Memories, Featured Photos, media types (screenshots, selfies, Live, videos…), map
- **Automatic organization**: AI tags, search by tag / place / date, face recognition, burst and near-duplicate grouping, trip detection, daily featured photos, memories by theme and person
- **Upload**: from the web page (zip supported), an iOS Shortcut, or straight into R2 with rclone or any S3 tool; new files are imported within about a minute
- **Passcode lock** (optional): a 6-digit passcode on a lock screen; originals and thumbnails go through the same check

> Photo analysis (image embeddings, aesthetic score, faces) runs **in the browser**: your phone or computer computes it in the background while the page is open and sends the results back. The server needs no GPU and costs nothing.

The interface is in English. Code comments and commit messages are mostly in Chinese.

---

## Contents

- [One-click deploy](#one-click-deploy)
- [Configuration](#configuration)
- [Uploading photos](#uploading-photos)
- [Passcode and tokens](#passcode-and-tokens)
- [Architecture](#architecture)
- [Algorithms](#algorithms)
- [Free plan budget](#free-plan-budget)
- [Admin endpoints](#admin-endpoints)
- [Local development](#local-development)
- [Offline tools: aesthetic head and text prototypes](#offline-tools-aesthetic-head-and-text-prototypes)
- [Models and licenses](#models-and-licenses)
- [License](#license)

---

## One-click deploy

On every push to `main`, GitHub Actions runs `scripts/setup.mjs`, which sets up everything below. It is safe to run again and again: existing resources are left alone, and only what is missing or different gets changed.

| Step | What it does |
|---|---|
| Resources | Creates the D1 database, R2 bucket, queue and dead-letter queue (skips any that exist) |
| Config | Generates `api/wrangler.jsonc` from `api/wrangler.template.jsonc` (ids, names, domain, vars) |
| Database | Applies every migration in `api/migrations/`; a new database is built from empty to current, including the prototype vectors analysis needs |
| Secrets | Sets the passcode, session secret, and upload / admin tokens. Generates a session secret if you didn't provide one. **Secrets are set before deploying**, so the site is never briefly unlocked |
| Deploy | Builds the frontend, deploys the Worker, binds your custom domain (or uses `*.workers.dev` if there is none) |
| Event notifications | New and deleted files under `Photos/` in the bucket → queue (so files copied straight into R2 are imported too) |
| WAF | Only with `SITE_DOMAIN`: rate-limits `/api/auth/login` (5 requests per 10 s per IP); with a passcode, blocks `/api/admin/*` requests that carry no credentials at the edge. Only rules whose description starts with `[photogallery]` are added or replaced; your own rules are kept |

### 1. Fork this repository

Fork it to your account (or download the code and push it to your own repository). Deployment only uses the settings in your own repository.

### 2. Create a Cloudflare API token

Cloudflare dashboard → My Profile → API Tokens → Create Token → Custom token, with these permissions:

| Scope | Permission |
|---|---|
| Account | Workers Scripts: Edit |
| Account | D1: Edit |
| Account | Workers R2 Storage: Edit |
| Account | Queues: Edit |
| Account | Workers AI: Read (for tagging) |
| Account | Account Settings: Read |
| Zone | Zone: Read, Workers Routes: Edit, DNS: Edit (to bind a custom domain) |
| Zone | Zone WAF: Edit (for WAF rules; without it the WAF step is skipped and everything else still works) |

Limit the zone scope to the domain you'll use. Without a custom domain you can leave out the Zone rows.

> R2, Images and Media must be enabled once in the Cloudflare dashboard before first use (even on the free plan). Images and Media have free allowances and are billed beyond them; see Cloudflare's pricing pages.

### 3. Add settings to the GitHub repository

Settings → Secrets and variables → Actions:

**Secrets**

| Name | Required | Description |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | ✓ | The token from step 2 |
| `PASSCODE` | Recommended | A 6-digit passcode. Without it the library is public: anyone who opens the site sees everything |
| `SESSION_SECRET` | | Signing key for the session cookie. Generated and stored in the Worker if omitted; it is never replaced afterwards |
| `UPLOAD_TOKEN` | | For tools that can't log in, such as an iOS Shortcut (upload only) |
| `WIDGET_TOKEN` | | For the iPhone Home Screen widget (can only fetch a random Featured Photo) |
| `ADMIN_TOKEN` | | For calling `/api/admin/*` with curl |

Secrets you leave empty don't overwrite values already set on the Worker (you can also change them in the Cloudflare dashboard).

**Variables** (all optional)

| Name | Default | Description |
|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | auto | Required if the token can see more than one account |
| `SITE_DOMAIN` | none (uses workers.dev) | e.g. `photos.example.com`; must be a zone in this account |
| `WORKER_NAME` | `photogallery` | |
| `D1_NAME` | `<WORKER_NAME>_d1` | |
| `R2_BUCKET` | `<WORKER_NAME>` | Set it to use an existing bucket. Photos live under `Photos/` in the bucket |
| `R2_LOCATION` | auto | Location hint for a new bucket: `apac`, `weur`, `enam`… |
| `QUEUE_NAME` / `DLQ_NAME` | `<WORKER_NAME>-queue` / `-dlq` | |
| `TZ_OFFSET_MINUTES` | `480` | Your UTC offset in minutes (480 = UTC+8). Video capture times and "today" use it |
| `GEO_CONTACT` | none | Contact info for reverse geocoding (OpenStreetMap Nominatim); its usage policy asks for one |
| `LOCK_WALLPAPER` | none | Lock screen wallpaper (an R2 key or an image URL) |

### 4. Run it

Actions → Deploy → Run workflow (or push to `main`). The last line of the log is your site's URL.

Pull requests only typecheck and build; they never deploy. A repository without `CLOUDFLARE_API_TOKEN` only runs the checks.

### Deploying from your own machine

```bash
npm ci --prefix api && npm ci --prefix web
```

```bash
CLOUDFLARE_API_TOKEN=... SITE_DOMAIN=photos.example.com PASSCODE=123456 node scripts/setup.mjs
```

Add `--dry-run` first to see what it would do (read-only, changes nothing).

---

## Configuration

Deployment settings are in the tables above. Other tunable values in the code live in:

- `CONFIG` in `api/src/media.ts`: thumbnail / preview sizes, upload limit, geocoding, analysis model name
- `api/src/weights.ts`: photo score weights
- `M` in `api/src/memories.ts`: memory thresholds and pacing
- Constants at the top of `api/src/index.ts`: batch sizes, write budget, import delay

---

## Uploading photos

Photos live under `Photos/` in the R2 bucket, named by capture date: `Photos/2026/12/2026-12-09-1.heic`. Files the app generates (thumbnails, previews, transcoded video) go under `Photos/_app/`. The contents of your originals are never modified.

| Method | How |
|---|---|
| Web page | Upload button at the top right of Library, or drag files / a zip onto the window. Large files are uploaded in parts |
| iOS Shortcut | `POST https://your-domain/api/upload?filename=IMG_0001.HEIC&date=2026-12-09` with header `Authorization: Bearer <UPLOAD_TOKEN>` and the file as the request body. `date` defaults to today |
| rclone / S3 tools | Copy into `Photos/` anywhere, with any file name. The R2 event notification imports it about a minute later (waiting for both halves of a Live Photo), and **moves** the file to the date-based name above (emptied folders are removed) |
| Deleting | Delete in the web app, or delete the original from R2; derived files and database rows are cleaned up |

Supported: HEIC / JPEG / PNG / WebP / GIF / AVIF / TIFF / DNG and MOV / MP4 / M4V / WebM / MKV / 3GP. A photo and a video with the same name are paired as a Live Photo. The daily cron also rescans to pick up anything missed.

**iPhone Home Screen widget**: [`tools/scriptable-widget.js`](tools/scriptable-widget.js) shows a random Featured Photo using the free [Scriptable](https://scriptable.app) app. Paste it into a new script, run it once to enter your site address and `WIDGET_TOKEN`, then add a Scriptable widget.

Each photo uses 2 Cloudflare Images transformations (thumbnail and preview; the free allowance is 5000 a month), so at most 300 new files are imported per day (`CONFIG.SCAN_DAILY_LIMIT`); the rest wait for the next day. Importing a few thousand existing photos takes several days; raise the limit if you pay for Images.

Importing reads EXIF (time, location, camera), makes a thumbnail and preview (Cloudflare Images), transcodes video and grabs a still (Cloudflare Media), tags with Workers AI, and reverse-geocodes. The photo then waits for a browser to compute its embedding and faces.

---

## Passcode and tokens

With `PASSCODE` set:

- The site opens on a lock screen asking for 6 digits. Logging in sets a long-lived `__Host-pg_session` cookie (HttpOnly, Secure, SameSite)
- After 5 wrong attempts the IP is locked out for 1 minute, then 5 minutes, 15 minutes, 1 hour (tracked in D1's `auth_attempts`), on top of the WAF rate limit
- All of `/api/*` and `/media/*` (originals, thumbnails, video) require login. Photos are always read from R2 by the Worker and served same-origin from `/media/`, so no CORS setup is needed
- `UPLOAD_TOKEN` can only call the upload endpoints; `WIDGET_TOKEN` can only fetch a random Featured Photo; `ADMIN_TOKEN` can only call `/api/admin/*`
- Changing `SESSION_SECRET` logs out every device

**If your bucket had a public domain** (R2 → bucket → Settings → Public access / Custom Domains), turn it off once the passcode is on; otherwise anyone who knows a file's address can open the original and bypass the passcode.

Without `PASSCODE` the library is simply public, with no lock screen.

---

## Architecture

```
              ┌──────────── Browser / home-screen app (React) ────────────┐
              │  Library, Collections, viewer, upload                       │
              │  Photo analysis (Web Worker + onnxruntime-web, WebGPU/WASM)  │
              │  MobileCLIP2 embedding · aesthetics · YuNet faces · mbf face features │
              │  Local library: SQLite (OPFS) in a worker, works offline     │
              └───────────────┬────────────────────────────────────────────┘
                              │ /api/*  /media/* (same origin)
┌─────────────────────────────▼──────────────────────────────────────────────┐
│ Cloudflare Worker (Hono)  static frontend + API + auth                      │
│   ├─ D1   metadata, analysis, people, trips, memories, daily summaries       │
│   ├─ R2   Photos/ originals · Photos/_app/ thumbnails, previews, video      │
│   ├─ Queue  import, tagging, geocoding, the daily pipeline                   │
│   │         (each message gets its own CPU budget)                           │
│   ├─ Images / Media / Workers AI   thumbnails · video transcode · tags       │
│   └─ Cron  daily at 00:30 UTC                                                │
└─────────────────────────────────────────────────────────────────────────────┘
      ▲ R2 event notifications (new / deleted files → queue)
```

### Local library

Every photo list (Library, albums, search, people, trips, map…) is queried in the browser, not on the server. Photo metadata lives in SQLite on OPFS (`web/src/lib/db/`), with indexed columns and small tables for albums, people, tags and search terms. The Worker only serves incremental sync (`/api/sync`: what changed since the last revision). Edits go to an outbox (stored in the same database, shared by all tabs) and show up immediately; they are layered over the synced data until the server confirms them. With several tabs open, one tab (holding a Web Lock) runs the database worker, which also sends the outbox, and the others query it over a BroadcastChannel; when that tab closes, another takes over.

### The daily pipeline

The cron starts it; each step is one queue message that enqueues the next. When a step can't finish in one go, it saves its progress and re-enqueues itself 20 seconds later (the free plan limits CPU and subrequests per invocation, so every invocation does a small, resumable batch):

```
rescan for missed files → (wait 30 min so new photos get tagged)
derive → people → featured → trips → memories
```

### Layout

```
api/          Worker (TypeScript, Hono)
  src/index.ts      routes, queue, daily pipeline
  src/media.ts      import, EXIF, thumbnails, video, geocoding
  src/derive.ts     derived data (bursts, moments, photo score)
  src/stats.ts      daily summaries, library-wide distributions
  src/people.ts     face assignment, clustering
  src/featured.ts   featured photos
  src/trips.ts      trips
  src/memories.ts   memories
  src/auth.ts       passcode, sessions, tokens
  migrations/       D1 migrations (from 0001)
web/          frontend (React 19, Vite, Tailwind 4, Konsta UI)
  src/analysis/     in-browser photo analysis
  src/lib/db/       local library (SQLite schema, queries, sync worker)
scripts/setup.mjs   one-click deploy
tools/analysis/     offline scripts: aesthetic head distillation, text prototypes
```

---

## Algorithms

### Photo analysis (in the browser)

The browser reads each preview image and computes:

| Purpose | Model | Size | Output |
|---|---|---|---|
| Image embedding | Apple MobileCLIP2-S0 vision tower (fp32) | 45.6 MB | 512-d |
| Aesthetic score | Linear head distilled from CLIP ViT-L/14 + the LAION aesthetic predictor onto MobileCLIP2 | 2 KB | roughly 1–10 |
| Face detection | YuNet 2023mar | 233 KB | box + 5 landmarks |
| Face features | InsightFace w600k_mbf | 13.6 MB | 512-d |

- About 60 MB in total, cached after the first download; phones can run it too. Uses WebGPU when available, otherwise WASM
- No quantized models: the same image's embedding drifts too much for near-duplicate thresholds to hold
- MobileCLIP2 preprocessing: resize the short side to 256, center-crop, divide pixels by 255, with **no** mean/std normalization
- The LAION aesthetic head is itself linear (no activations between its layers), so distillation is a ridge regression on MobileCLIP2 embeddings fitted to the L/14 scores: rank correlation 0.84 in 5-fold cross-validation on the whole library
- Also computed: sharpness, sharpness of the largest face, and a utility score (similarity to screenshot, document, receipt, QR code… prototypes versus photo prototypes)
- The text tower is only used by the offline tools (turning prompts into utility and theme prototype vectors, see "Offline tools" below); the frontend doesn't load it. The search box matches dates, or tag / category / place prefixes; there is no semantic search

### Derived data (daily, incremental by "dirty days")

When photos are added or removed, dates / places / categories change, analysis arrives or people change, database triggers record the affected day in `derive_dirty`; only those days are recomputed.

1. **Eligible photos**: screenshots, documents, screen recordings, high-utility images and archived photos are excluded from Featured and Memories
2. **Near-duplicate groups (bursts)**: within a day, each photo is compared with every photo in the previous 10 minutes and joins a group if the gap is ≤ 60 s with cosine ≥ 0.87, or ≤ 10 min with ≥ 0.91 (and ≥ 0.84 with the group's first photo, so groups don't drift). Each group's representative maximizes `0.6 × technical + 0.4 × aesthetic percentile`
3. **Logical days and moments**: photos taken before 4 a.m. count toward the previous day. Each day is split into "moments" with PhotoTOC's adaptive gap rule (split when a gap is ≥ 17× the geometric mean of the surrounding 10 gaps), plus splits on > 2 km jumps or big visual changes; tiny segments merge into a neighbor
4. **Location fill-in**: photos without GPS inherit the place of the nearest located photo within 3 hours on the same day (used only for derived data, never shown on the map)
5. **Photo score** (every term is a library-wide percentile):

   ```
   score = (0.35 aesthetic + 0.20 people + 0.10 event + 0.15 uniqueness
            + 0.12 preference + 0.05 category prior + 0.03 taken by you) × (0.6 + 0.4 × technical)
   ```

   - People: each large-enough face scores "who × how much of the frame × how sharp" (named / favorite person 1, "me" 0.8, unnamed person 0.6, stranger 0.3)
   - Event: the moment's salience (burst groups, duration, novelty)
   - Uniqueness: mean distance to the 10 nearest moment centroids (per moment, not pairwise per photo)
   - Preference: favorited, in albums, shared, viewed
   - Technical quality (sharpness) multiplies the total, so blurry photos can't rank high on aesthetics alone

**Scaling**: library-wide distributions (9 metrics such as aesthetics and sharpness) are never recomputed by scanning the whole library. Each day keeps a summary row (`day_stats`: embedding sum plus 200-bin histograms) and the library total is the sum of days; recomputing some days subtracts their old rows and adds the new ones. Day-to-day reads depend only on how much changed, not on library size, and only rows that actually changed are written back.

### People

- Faces in screenshots and documents are ignored. Creating a new person requires a clear, large, roughly frontal face (`det ≥ 0.8`, `≥ 40 px`, `|yaw| ≤ 45°`); other faces can only join existing people
- Up to 20 exemplar faces per person (preferring ones you confirmed, spread across different days). Similarity to a person = mean of the top 3 cosines against the exemplars
- Daily: a new face with ≥ 0.40 that beats the runner-up by ≥ 0.06 is assigned automatically; 0.30–0.40 goes to Review Photos. Unassigned faces are clustered with average linkage, and clusters become unnamed people. Each day's pool is the newest 500 unassigned faces plus an older slice of 500 that moves back a step each day (covering two years in a few days), and shrinks as the number of people grows so one run stays within the free plan's CPU limit
- You can name, merge, favorite (shown more), hide (shown nowhere), mark Not This Person, and set "me"

### Featured Photos

- A rotating queue over the whole library rather than a monthly snapshot. Candidates: eligible photos, one per burst group, at most 2 per moment and 15% per month, excluding anything featured in the last 30 days or removed by you
- Each day a batch is drawn weighted by score squared (analyzed photos ÷ 700, clamped to 5–20); a draw is skipped if its centered cosine to anything drawn in the last 30 days is ≥ 0.5

### Recent Days

One card per logical day for the last 30 days: Today / Yesterday / weekday / date, with the day's most common place (or tag) underneath. It doesn't wait for analysis: freshly uploaded photos appear right away, filtered by category.

### Trips

Decided per day, with as few rules as possible:

1. **One summary row per day**: photo count, landscape + city count, cities visited, the last city of the day, foreign time zone or not, flight / train / hotel tickets or not
2. **Home bases**: any city seen on ≥ 6 days within ±90 days (there can be several, e.g. home and work); places visited ≥ 4 times in the previous 182 days count as "frequent" and stop being trips
3. **Evidence per day**: > 80 km from every home base, a foreign time zone, or a ticket without location → away; within 30 km → home; a sudden jump in photos with mostly landscapes → looks like travel
4. **Joining**: away / travel-looking days separated by ≤ 2 uncertain days (≤ 5 abroad) are joined; a home day breaks the trip. Overnight trips need ≥ 8 photos, day trips (≥ 150 km) ≥ 15. Trips without location evidence are offered as "possible trips" for you to confirm
5. **Title**: each day votes for its last city; looking at city → province → country, the first level where ≤ 2 places win ≥ 75% of the votes is used ("Dali · Lijiang", "Yunnan", "Japan"); journeys across 3+ provinces use "first stop · farthest stop"

### Memories

| Type | Roughly when |
|---|---|
| Trip | A finished trip; again on its first anniversary |
| On This Day | This day in a past year, falling back to that year's week or month |
| Person, You and Them, People Together | Named or favorite people across enough days |
| Big event | One moment with many bursts, long duration and high salience |
| Theme | Food, beach, snow, sunset, flowers, night city… (photos high on a text prototype, spread over ≥ 6 days) |
| Season, holiday, weekend, frequent place, Something New | See `api/src/memories.ts` |
| Year in review, Recent Highlights, last month | Fillers |

- **Score**: `0.35 top-10 photo score + 0.25 moment salience + 0.20 span + 0.20 timeliness (anniversary, same season, holiday)`, minus overlap with recent memories
- **Picking photos**: `clamp(4√available, 8, 40)` photos; quotas per moment proportional to √bursts, then photo score + MMR (λ = 0.7) within each moment with at least 10 minutes between picks, finally sorted by time
- **Pacing**: at least 2 days between new memories, each stays 30 days; cooldowns per type and per person; skipped if > 30% of its photos overlap memories from the last 60 days
- **Incremental**: one summary row per day (`memory_days`, with a fingerprint); each candidate's signature comes from the fingerprints of the days it uses, and unchanged signatures aren't re-picked
- You can favorite (kept forever), change the cover, Show Fewer Like This (that person / theme appears less), Delete Memory, or remove photos from a memory

---

## Free plan budget

The whole project is designed for the Workers free plan: very little CPU per invocation (short bursts over the limit are tolerated, sustained use is killed), at most 50 subrequests per invocation, D1 at 5 million reads / 100,000 writes per day, and 5000 Images transformations per month.

- Each queue message does a small batch (kept under roughly 300 ms of CPU: about 1500 photos per batch for derive and memory summaries, 2500 for picking), saves its progress and re-enqueues itself 20 seconds later
- Derived writes have a daily budget; when it's used up, the rest waits for tomorrow
- Day-to-day reads depend only on what changed (daily summaries, incremental memories)
- At most 300 new files imported per day; tagging and geocoding have daily caps too (`*_DAILY_LIMIT` in `CONFIG`)
- Photo analysis runs in the browser and costs the Worker no CPU
- Photo lists are queried locally; opening the app only fetches what changed
- Queue consumer concurrency 2, 10 retries, failures go to the dead-letter queue

In practice: the author's library has about 7000 items with a few dozen new photos a day, using only a small fraction of the free allowances.

---

## Admin endpoints

With a passcode, send `Authorization: Bearer <ADMIN_TOKEN>` (or the login cookie).

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://your-domain/api/admin/daily
```

| Endpoint | Purpose |
|---|---|
| `GET /api/admin/status` | Status of imports, analysis, queue, and the daily pipeline |
| `POST /api/admin/daily` | Run the daily pipeline now |
| `POST /api/admin/derive` / `people` / `featured` / `trips` / `memories` | Run one step (`memories?dry=1` only lists candidates; `?rebuild=1` rebuilds theme distributions) |
| `POST /api/admin/stats/rebuild` | Rebuild daily summaries and library-wide distributions (after changing the image model); runs in pages through the daily derive step |
| `POST /api/admin/analysis/rescore` | Recompute aesthetic and utility scores after changing the head / prototypes (in batches, with `after`) |
| `POST /api/admin/retag` / `regeo` / `still` | Re-tag / re-geocode / fill in Live Photo still times |
| `POST /api/admin/retry` | Retry failed jobs (`ids`, `type + target`, or all) |
| `POST /api/admin/clean` | Clean up records whose originals were deleted, junk files and orphan rows. Preview only unless `force=1` |

---

## Local development

```bash
npm ci --prefix api && npm ci --prefix web
```

```bash
npm --prefix api run dev
```

```bash
npm --prefix web run dev
```

`wrangler dev` runs on `localhost:8787` and Vite on `localhost:5173`, proxying `/api` and `/media`. To point the frontend at your live site, put `VITE_API_TARGET=https://your-domain` in `web/.env.local` (with a passcode, log in on the live site first, or run the local Worker without one).

The local Worker needs `api/wrangler.jsonc`: run `node scripts/setup.mjs` once (it creates resources on Cloudflare), or copy `wrangler.template.jsonc` and fill it in yourself. Local secrets go in `api/.dev.vars`.

Typecheck:

```bash
web/node_modules/.bin/tsc --noEmit -p api
```

Database changes: add a new numbered file in `api/migrations/`; it is applied on deploy.

Frontend conventions (reuse existing components, the shared loading style, destructive actions in red, etc.) are in [CLAUDE.md](CLAUDE.md) (Chinese).

---

## Offline tools: aesthetic head and text prototypes

The scripts in `tools/analysis/` only need to run when you change the image model or the prompts; their output goes into D1's `prototypes` table. Results for the current model ship with the repository (migration `0053_prototypes_seed.sql`), so normally you don't need them.

Install dependencies in a scratch directory (not in the project): `npm i @huggingface/transformers@4 sharp onnxruntime-node`. Put the models in the working directory:

- `models/Xenova/clip-vit-large-patch14/` (teacher, fp16)
- tokenizer files from `models/Xenova/clip-vit-base-patch32/` (MobileCLIP2's text tower uses the OpenAI CLIP tokenizer)
- `mc2/vision_model.onnx`, `mc2/text_model.onnx` (from `felixhrdyn/mobileclip2-s0-onnx`, fp32)

Steps:

1. Download the LAION aesthetic head `sac+logos+ava1-l14-linearMSE.pth`, run `python3 -I pth2bin.py <pth> laion.json` (restricted parsing that never executes pickle code), then `node collapse_laion.mjs` to merge it into a linear head
2. Export `all.json` (`SELECT id, category FROM assets WHERE archived = 0`), then `THUMB_BASE=https://your-domain/media THUMB_COOKIE='__Host-pg_session=…' python3 distill_dl.py` to download thumbnails
3. `node distill.mjs`: the L/14 LAION score (teacher) and the MobileCLIP2 embedding (student) for every photo
4. `node fit_aes.mjs`: ridge regression; writes `aes_head.json` and the 5-fold cross-validated correlation
5. `node prototypes.mjs`: text prototypes
6. Write them to `prototypes` (little-endian float32, `model` = the current analysis model name), then call `POST /api/admin/analysis/rescore` in batches

---

## Models and licenses

The models are not in the repository; they are downloaded from Hugging Face at build time (`web/vite.config.ts`) and bundled into the frontend's static files. Each has its own license:

- **MobileCLIP2**: Apple's apple-amlr license (research use)
- **YuNet**: MIT
- **InsightFace w600k_mbf**: non-commercial research use only

Personal use is fine. For commercial use or running it as a public service, read these licenses first and swap in more permissively licensed models if needed.

---

## License

The code is released under the [MIT](LICENSE) license. The models are not covered by it; each keeps its own license listed above.
