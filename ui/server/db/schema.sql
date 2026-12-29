-- Everything the Saudi edition records before the user applies. From `drafted`
-- on, a job's status lives in upstream's job_search_tracker.csv, written only
-- by ui/scripts/tracker_write.ts. Every statement is idempotent.

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS company_aliases (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('ar', 'en')),
  PRIMARY KEY (company_id, alias)
);
CREATE INDEX IF NOT EXISTS company_aliases_alias ON company_aliases(alias);

-- id is the posting's certain key: dedup.ts's certainKey, or the source's own
-- vendor key. Two postings with one id are one job; upsertJob merges on it.
-- upstream_key is tools/job_key.py's make_key, the key upstream's
-- seen_jobs.json uses. Different postings may share it.
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  upstream_key TEXT NOT NULL,
  source TEXT NOT NULL,
  url TEXT NOT NULL,
  url_clean TEXT NOT NULL,
  company_id INTEGER REFERENCES companies(id),
  title TEXT NOT NULL,
  location TEXT,
  remote INTEGER CHECK (remote IN (0, 1)),
  posted_at TEXT,
  salary_text TEXT,
  salary_min INTEGER,
  salary_max INTEGER,
  salary_currency TEXT CHECK (salary_currency IS NULL OR length(salary_currency) = 3),
  salary_period TEXT CHECK (salary_period IN ('month', 'year')),
  employment_type TEXT CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'freelance')),
  description TEXT,
  summary TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  -- The columns below are added to an older file by db/index.ts (ADD_COLUMNS); keep the two lists alike.
  -- The id the source's own `detail` command takes (`<vendor>:<board>:<job_id>` for ats-search).
  portal_id TEXT,
  -- Where the description came from: the source's list, its `detail` command, or the posting's page.
  description_source TEXT CHECK (description_source IN ('list', 'detail', 'page')),
  description_at TEXT,
  -- What the posting states (text.ts workModeOf); NULL when it states none.
  work_mode TEXT CHECK (work_mode IN ('onsite', 'hybrid', 'remote')),
  -- The closing date: the one the source states (ends_on), else the one the posting text states (closing.ts
  -- closingDate), YYYY-MM-DD; NULL when neither states one.
  closes_on TEXT,
  -- The internship, graduate or Tamheer door of the company's careers site the job was read from (discover/doors.ts);
  -- NULL for any other job. The title is kept as the posting wrote it.
  door TEXT CHECK (door IN ('internship', 'graduate', 'tamheer')),
  -- The last day to apply the source itself states (a board's end date field, a page's JSON-LD validThrough),
  -- YYYY-MM-DD; NULL when it states none.
  ends_on TEXT,
  -- 1 when no source that read the job lists only jobs of the user's places (a board read whole or asked for the
  -- country, a list read whole): a job of it that states no place may be anywhere, and waits for its place
  -- (filters.ts location_unknown). 0 once a source asked for the places lists it.
  spans_places INTEGER NOT NULL DEFAULT 0 CHECK (spans_places IN (0, 1)),
  -- 1 while the title is only the kind of offer a Telegram post named ("Internship Program", telegram-search's row with
  -- no role): the posting's own title replaces it once, when the enrich step reads one (db saveTitle).
  title_from_kind INTEGER NOT NULL DEFAULT 0 CHECK (title_from_kind IN (0, 1)),
  -- 1 once the job was judged in the user's places, and from then on: such a job is set aside for its place, never
  -- deleted for it (db OUT_OF_PLACE). NULL for a job stored before this was noted.
  was_in_place INTEGER CHECK (was_in_place IN (0, 1)),
  -- What the posting's own words say of its level, read by code (level.ts): the fewest years of experience it asks for,
  -- NULL when it does not say or is unclear, and whether it is for fresh graduates. The AI's reading of the years
  -- (job_scores.years_asked) wins once it has read them.
  years_stated INTEGER,
  for_graduates INTEGER CHECK (for_graduates IN (0, 1)),
  CHECK (salary_min IS NULL OR salary_max IS NULL OR salary_min <= salary_max)
);
CREATE INDEX IF NOT EXISTS jobs_url_clean ON jobs(url_clean);

-- The title gate's tier for a job (relevance.ts), recomputed with filter_results whenever the preferences change.
-- why_code and why_term say why, for the page to word.
CREATE TABLE IF NOT EXISTS job_relevance (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK (tier IN ('on_target', 'maybe', 'off_target')),
  why_code TEXT NOT NULL,
  why_term TEXT
);

-- Whether a title is the user's kind of role, said by the AI (titles/judge.ts) or by the user ("Bring back" on a title
-- the AI set aside). title_norm is the title normalized (text.ts); settings_hash covers the settings the AI was given
-- (titles/judge.ts settingsHash). An 'ai' verdict counts only under the settings it was given; an 'owner' verdict counts
-- under any settings and the AI never replaces it. No company and no reason is stored.
CREATE TABLE IF NOT EXISTS title_verdicts (
  title_norm TEXT NOT NULL,
  settings_hash TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('keep', 'drop')),
  origin TEXT NOT NULL CHECK (origin IN ('ai', 'owner')),
  at TEXT NOT NULL,
  PRIMARY KEY (title_norm, settings_hash)
);

-- The preferences filter_results and job_relevance were computed from, as a hash: a different hash recomputes both.
CREATE TABLE IF NOT EXISTS derived_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  prefs_hash TEXT NOT NULL,
  -- The user's answer to "are you a current student" in those preferences: 1 yes, 0 no, NULL not said. A posting text
  -- fetched later is judged by it (saveText).
  student INTEGER CHECK (student IN (0, 1)),
  -- The most years of experience a posting may ask for in those preferences, or NULL for no limit. A score that
  -- arrives later is grouped by it (inboxEntry).
  max_years INTEGER CHECK (max_years >= 0),
  -- The years past which a job's score is held down in those preferences (choices.ts yearsLimit), or NULL for no limit.
  years_limit INTEGER CHECK (years_limit >= 0),
  -- The places in those preferences, a JSON list; empty is anywhere. The AI's location verdict is read against them
  -- (filters.ts locationVerdict).
  places TEXT CHECK (places IS NULL OR json_valid(places)),
  -- 1 when those preferences look for an intern or entry-level job (choices.ts seeksEntry).
  entry INTEGER CHECK (entry IN (0, 1)),
  -- 1 when an AI is chosen for scoring in those preferences: a job with no score yet is then listed on its own.
  scoring INTEGER CHECK (scoring IN (0, 1))
);

-- The last attempt to fetch a job's posting text, for a job whose source listed none. A job with no row and no text
-- is waiting. 'gone': the posting closed. 'blocked': the site refused. 'failed': anything else; tried again a few
-- times. 'empty': the page held no posting text.
CREATE TABLE IF NOT EXISTS job_enrich (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('gone', 'blocked', 'failed', 'empty')),
  error TEXT,
  tries INTEGER NOT NULL,
  at TEXT NOT NULL
);

-- The refresh's hard-filter verdict for a job. A job with a `failed` row is
-- hidden; `label` rows name what an active filter could not judge.
CREATE TABLE IF NOT EXISTS filter_results (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('failed', 'label')),
  PRIMARY KEY (job_id, name)
);

-- Jobs a check saw outside the user's places and did not keep (refresh.ts storePostings, db/index.ts dropOutOfPlace),
-- by the job's id: no text, only when it was last seen and the places it was judged against (placesKey). A job page is
-- not opened again for a job seen outside these places (discover/company.ts). A row under other places does not apply;
-- one not seen for SEEN_OUTSIDE_DAYS goes.
CREATE TABLE IF NOT EXISTS seen_outside (
  job_id TEXT PRIMARY KEY,
  places TEXT NOT NULL,
  seen_at TEXT NOT NULL
);

-- A row exists only while the job is pre-application.
CREATE TABLE IF NOT EXISTS job_status (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('new', 'saved', 'skipped')),
  updated_at TEXT NOT NULL
);

-- When the user first opened a job in the Inbox. A job with no row is unseen.
CREATE TABLE IF NOT EXISTS job_seen (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL
);

-- Why the user removed a job. 'other' is a removal with no reason given; a reason picked afterwards replaces it.
-- A file from before 'job_type' has its table rebuilt by db/index.ts (widenSkipReasons).
CREATE TABLE IF NOT EXISTS skip_reasons (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('salary', 'location', 'seniority', 'company', 'role_type', 'job_type', 'other')),
  PRIMARY KEY (job_id, reason)
);

CREATE TABLE IF NOT EXISTS skip_notes (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  note TEXT NOT NULL
);

-- from_status is NULL for the job's first status. `drafted` is the last
-- status this DB sees; later ones are /outcome's, in the CSV.
CREATE TABLE IF NOT EXISTS status_history (
  id INTEGER PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  from_status TEXT CHECK (from_status IN ('new', 'saved', 'skipped')),
  to_status TEXT NOT NULL CHECK (to_status IN ('new', 'saved', 'skipped', 'drafted')),
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS status_history_job ON status_history(job_id);

-- The first draft of rules, which no code ever wrote; less_rules replaces it.
DROP TABLE IF EXISTS rules;

-- The rules that set jobs aside (ui/server/less.ts). The user makes one from a job, or approves one the AI or the
-- app's pattern finder (learn.ts) proposed from the jobs they removed. A rule in use (approved and enabled) sets aside
-- every job its match covers; it deletes none. match is a JSON object of field to terms; reasons is the JSON list of
-- skip reasons it came from. origin says who made it; seen_at is when the user first saw it as a proposal.
CREATE TABLE IF NOT EXISTS less_rules (
  id INTEGER PRIMARY KEY,
  phrase TEXT NOT NULL CHECK (length(trim(phrase)) > 0),
  match TEXT NOT NULL CHECK (json_valid(match)),
  reasons TEXT NOT NULL CHECK (json_valid(reasons)),
  state TEXT NOT NULL CHECK (state IN ('proposed', 'approved', 'rejected')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The columns below are added to an older file by db/index.ts (ADD_COLUMNS); keep the two lists alike.
  origin TEXT NOT NULL DEFAULT 'you' CHECK (origin IN ('you', 'ai', 'app')),
  seen_at TEXT
);

-- The skipped jobs a rule came from: its source line.
CREATE TABLE IF NOT EXISTS less_rule_sources (
  rule_id INTEGER NOT NULL REFERENCES less_rules(id) ON DELETE CASCADE,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  PRIMARY KEY (rule_id, job_id)
);

-- Skips the AI has already turned into proposals. A skipped job without a row
-- counts toward the nudge. The row goes when the job leaves `skipped`.
CREATE TABLE IF NOT EXISTS reviewed_skips (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  reviewed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS source_runs (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT CHECK (outcome IN ('ok', 'error')),
  error TEXT,
  -- Set when outcome is 'ok'.
  fetched INTEGER,
  new INTEGER,
  merged INTEGER,
  hidden INTEGER,
  -- How the source was read and why: the rung that read a careers page and what led to it (fetch/read.ts ReadHow).
  how TEXT CHECK (how IS NULL OR json_valid(how)),
  -- Set when outcome is 'ok', and NULL in a run from before they were counted. board: how many jobs the board itself
  -- lists (what was read, for a board read whole; the count the board states, for one asked for the places), NULL when
  -- that is not known. in_places: of the jobs read, how many are in the user's places by the app's place rule
  -- (filters.ts placeVerdict); a job that states no place counts only when the source lists only jobs of the places.
  -- NULL when the user chose no places.
  board INTEGER,
  in_places INTEGER,
  -- The process that made the run (server/elsewhere.ts): one that is gone left its unfinished runs behind.
  pid INTEGER
);
CREATE INDEX IF NOT EXISTS source_runs_source ON source_runs(source, id);

-- How refresh reads a followed company, as careers discovery last found it
-- (ui/server/discover/). kind 'reader': an ats-search reader, its board, and a
-- careers URL the reader detects. 'list': a page of job links read through the
-- ladder; vendor names an ATS with no reader, if any. 'none': nothing found.
-- start_url is where discovery began and where it begins again. trail is the
-- JSON list of pages it looked at.
CREATE TABLE IF NOT EXISTS company_sources (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  start_url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reader', 'list', 'none')),
  vendor TEXT,
  board TEXT,
  url TEXT,
  found_at TEXT NOT NULL,
  trail TEXT NOT NULL CHECK (json_valid(trail)),
  -- The rung of the blocked-page ladder that last held this company's job list; its next read starts there.
  read_rung TEXT CHECK (read_rung IN ('plain', 'headless', 'visible')),
  -- The AI's yes or no for each door the rules left open, by the door's url (discover/judge.ts), asked once at follow time.
  door_verdicts TEXT CHECK (door_verdicts IS NULL OR json_valid(door_verdicts)),
  -- The list's own place filter for the person's places (fetch/place_filter.ts): {"for": the places it was looked for,
  -- "found": {"url", "place"} of the filtered list, null when the page offers none that holds}. Looked for again when
  -- the places change.
  place_filter TEXT CHECK (place_filter IS NULL OR json_valid(place_filter)),
  -- When the ways to register interest on the company's site were last looked for (a follow, a relink, or a check's
  -- look at the doors, discover/company.ts); null when never since this column came. A check looks at the oldest first.
  doors_at TEXT,
  CHECK ((kind = 'reader') = (board IS NOT NULL AND vendor IS NOT NULL)),
  CHECK ((kind = 'none') = (url IS NULL))
);

-- The careers page the careers finder judged for a followed company (discover/careers.ts): its careers link, remembered
-- until the user changes the link or the page stops working. state: confirmed (tied to the company's own site, with a
-- job list the script confirmed); unsure (tied, the list not confirmed: its jobs are shown and the row carries a quiet
-- mark); held (nothing ties it to the company, a possible namesake: its jobs wait out of the Inbox until the user
-- confirms the page or changes it). origin: ai for the finder's verdict; owner for a link the user gave or a page they
-- confirmed, which no later verdict replaces and which is never held. by: who decided (script, ai, no_ai when the script
-- judged a page today's discovery found because no AI was chosen or its call failed, owner). tie and confirm say how
-- the page is tied and its list confirmed, NULL when it is not; why holds the check's reasons. doubt is what the check
-- doubts of the page, as JSON (careers_check.ts Doubt): a page the finder picked with a doubt is held.
CREATE TABLE IF NOT EXISTS careers_pages (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('confirmed', 'unsure', 'held')),
  origin TEXT NOT NULL CHECK (origin IN ('ai', 'owner')),
  by TEXT NOT NULL CHECK (by IN ('script', 'ai', 'no_ai', 'owner')),
  tie TEXT,
  confirm TEXT,
  why TEXT NOT NULL CHECK (json_valid(why)),
  judged_at TEXT NOT NULL,
  doubt TEXT CHECK (doubt IS NULL OR json_valid(doubt)),
  CHECK (origin = 'ai' OR state <> 'held')
);

-- The doors of a company's careers site, as careers discovery last found them (ui/server/discover/doors.ts): a list of
-- jobs, a form or a mailbox where a person registers interest by hand (`url` is the form's page, or mailto:<address>),
-- or a door the person said no to (skipped, never opened). program is what the door is for. done_at is when the person
-- marked a register-interest task done; it stays through a new discovery of the same door.
CREATE TABLE IF NOT EXISTS company_doors (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  program TEXT NOT NULL CHECK (program IN ('jobs', 'internship', 'graduate', 'tamheer')),
  how TEXT NOT NULL CHECK (how IN ('list', 'form', 'mailbox', 'skipped')),
  label TEXT NOT NULL,
  found_at TEXT NOT NULL,
  done_at TEXT,
  PRIMARY KEY (company_id, url)
);

-- The posting translated on demand into one UI language. source_hash is the
-- SHA-256 of the description it was made from: a row whose hash is not the
-- current description's is stale and never served, so a changed posting is
-- translated again.
CREATE TABLE IF NOT EXISTS job_translations (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  lang TEXT NOT NULL CHECK (lang IN ('en', 'ar')),
  source_hash TEXT NOT NULL,
  text TEXT NOT NULL CHECK (length(trim(text)) > 0),
  translated_at TEXT NOT NULL,
  PRIMARY KEY (job_id, lang)
);

-- A job merged into another. It stays in jobs with its status and history; it is only left out of the Inbox,
-- scoring and duplicate detection, which show the job it was merged into. kind: 'user' is a merge an older version made
-- when the user answered a question it asked; 'identical' is dedup.ts's silent merge; 'places' is the same job posted in another city, shown as one more place
-- of the kept job. Deleting the row undoes the merge.
CREATE TABLE IF NOT EXISTS merged_jobs (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  into_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  merged_at TEXT NOT NULL,
  -- Added to an older file by db/index.ts (ADD_COLUMNS).
  kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'identical', 'places')),
  CHECK (job_id <> into_id)
);

-- A likely duplicate a check found. answer is 'different' once the user split a silent merge apart, which keeps the
-- two from being merged again; 'same' is from an older version that asked.
CREATE TABLE IF NOT EXISTS duplicate_pairs (
  job_a TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  job_b TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  answer TEXT CHECK (answer IN ('same', 'different')),
  answered_at TEXT,
  PRIMARY KEY (job_a, job_b),
  CHECK (job_a < job_b),
  CHECK ((answer IS NULL) = (answered_at IS NULL))
);

-- One AI call, recorded before the AI starts so no call is silent: a scoring batch, a posting's translation,
-- "Suggest rules", a batch of titles judged, one step of the careers finder, or a description read (purpose). Every call's tokens and cost are here, so the spend is in one
-- place. outcome is NULL while the run is going, or when the process died mid-run. jobs is the jobs sent (the removals
-- read, for "Suggest rules"; the titles, for titles); scored is the jobs scored, and NULL for the other purposes. lang
-- is the language asked for.
CREATE TABLE IF NOT EXISTS score_runs (
  id INTEGER PRIMARY KEY,
  runtime TEXT NOT NULL CHECK (runtime IN ('claude', 'opencode')),
  -- The model the user chose, replaced by the one the runtime reports using.
  model TEXT NOT NULL,
  -- The effort level the user chose; NULL is the runtime's default.
  effort TEXT,
  lang TEXT NOT NULL CHECK (lang IN ('en', 'ar')),
  jobs INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT CHECK (outcome IN ('ok', 'error')),
  error TEXT,
  scored INTEGER,
  duration_ms INTEGER,
  cost_usd REAL,
  tokens_in INTEGER,
  tokens_out INTEGER,
  -- The columns below are added to an older file by db/index.ts (ADD_COLUMNS); keep the two lists alike.
  purpose TEXT NOT NULL DEFAULT 'score' CHECK (purpose IN ('score', 'translate', 'propose', 'titles', 'careers', 'describe')),
  -- As source_runs.pid.
  pid INTEGER,
  CHECK ((outcome IS NULL) = (finished_at IS NULL)),
  CHECK ((outcome IS 'error') = (error IS NOT NULL))
);

-- A job's latest AI score. score holds the same number as ai_score (band is generated from it). The summary is
-- jobs.summary, written in summary_lang. reasons and gaps are JSON lists of plain text. reasons_ar and gaps_ar hold them
-- in Arabic when the scorer gave both languages, and reasons and gaps are then English; when they are null, reasons and
-- gaps are in summary_lang (a score from before both were asked for) or English (/rank's). years_read is 1 once the AI
-- was asked the fewest years of experience the posting asks for: years_asked is then that number, or NULL when the
-- posting does not say. A score from before that, or taken from /rank, has years_read 0. A file from before these two
-- columns is rebuilt by db/index.ts (addScoreYears), since the check that ties them cannot be added in place. The row
-- keeps the score as it was given: the hold for asking more years than the person's limit is put on as it is read
-- (db/index.ts holdYears).
CREATE TABLE IF NOT EXISTS job_scores (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  run_id INTEGER NOT NULL REFERENCES score_runs(id),
  ai_score INTEGER NOT NULL CHECK (ai_score BETWEEN 0 AND 100),
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND ai_score),
  band TEXT GENERATED ALWAYS AS (CASE WHEN score >= 75 THEN 'strong' WHEN score >= 55 THEN 'worth_a_look' ELSE 'weak' END) VIRTUAL,
  reasons TEXT NOT NULL CHECK (json_valid(reasons)),
  gaps TEXT NOT NULL CHECK (json_valid(gaps)),
  reasons_ar TEXT CHECK (json_valid(reasons_ar)),
  gaps_ar TEXT CHECK (json_valid(gaps_ar)),
  guard TEXT NOT NULL,
  summary_lang TEXT NOT NULL CHECK (summary_lang IN ('en', 'ar')),
  scored_at TEXT NOT NULL,
  years_asked INTEGER CHECK (years_asked BETWEEN 0 AND 60),
  years_read INTEGER NOT NULL DEFAULT 0 CHECK (years_read IN (0, 1)),
  CHECK (years_read = 1 OR years_asked IS NULL)
);

-- A job's scoring tries that gave no score (ui/server/scoring/score.ts). attempts counts them; at the limit, or on a
-- reason no retry can fix (no_posting), failed is 1 and the queue leaves the job out until the user asks for it.
-- The row goes when the job is scored or asked for again.
CREATE TABLE IF NOT EXISTS score_attempts (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  reason TEXT NOT NULL CHECK (reason IN ('missing', 'invalid', 'no_posting', 'timeout', 'parse', 'failed')),
  detail TEXT,
  failed INTEGER NOT NULL CHECK (failed IN (0, 1)),
  updated_at TEXT NOT NULL
);

-- The AI's gate verdicts for a scored job, as /rank stores them: a FAIL sets the job aside whatever its score.
CREATE TABLE IF NOT EXISTS score_verdicts (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  location TEXT NOT NULL CHECK (location IN ('PASS', 'FAIL', 'FLAG')),
  language TEXT NOT NULL CHECK (language IN ('PASS', 'FAIL', 'FLAG')),
  language_note TEXT,
  deadline TEXT
);

-- Companies the person stopped following, by the name they were followed under: never suggested again. The row goes
-- when the unfollow is undone. Undoing a follow is not an unfollow and writes no row.
CREATE TABLE IF NOT EXISTS unfollowed_companies (
  name TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

-- The followed companies the last full check held back, by the source name their runs are stored under, and why
-- (rotation.ts): 'failing', its last two checks failed, so it is checked at most once a day; 'later', the browser lane was
-- full, so a later check takes it, the companies checked longest ago first. `at` is when that check began. Each full
-- check writes the whole table again.
CREATE TABLE IF NOT EXISTS held_back (
  source TEXT PRIMARY KEY,
  why TEXT NOT NULL CHECK (why IN ('failing', 'later')),
  at TEXT NOT NULL
);

-- LinkedIn's requests, counted by the day (local) they started and by kind: a role search page, a followed company's
-- search page, a posting's text, a page of the suggestions run. `sent` counts each try, the CLI's retries included;
-- `refused` each one LinkedIn turned away: every try the CLI retried after a 429 or a 999, and a request still refused
-- after its retries; `server_failed` each try the CLI retried after LinkedIn's server failed (a 5xx)
-- (linkedin.ts linkedinQueue).
CREATE TABLE IF NOT EXISTS linkedin_requests (
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('role', 'company', 'detail', 'suggest')),
  sent INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0,
  server_failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);

-- The one queue every LinkedIn request of the computer waits in, the app's and `bun run refresh`'s alike: when the last
-- request started (ms since the epoch), the gap before the one after it, and whether it is still under way. While it
-- is, its start is its turn; once it ends it is the moment the request left the computer, as its CLI said.
CREATE TABLE IF NOT EXISTS linkedin_queue (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_start INTEGER NOT NULL,
  gap_ms INTEGER NOT NULL,
  sending INTEGER NOT NULL DEFAULT 0 CHECK (sending IN (0, 1))
);

-- When each LinkedIn search (linkedin.ts searchKey: kind, keywords and place) last ran without a refusal or an error,
-- written once its jobs are stored, by a check or a company's Look now, never by the suggestions run. Its next run
-- looks back from there (refresh.ts searchHours).
CREATE TABLE IF NOT EXISTS linkedin_searches (
  key TEXT PRIMARY KEY,
  last_ok TEXT NOT NULL
);

-- A LinkedIn company page's own id (urn:li:organization:<id>), the one a search by company takes (f_C), by the page's
-- slug (companies.ts linkedinCompanySlug): read from the page once (linkedin-search `company`) and kept. `id` is null
-- when the last read found none, and `error` says why when that read failed; `looked_at` is when it was read.
CREATE TABLE IF NOT EXISTS linkedin_company_ids (
  slug TEXT PRIMARY KEY,
  id TEXT CHECK (id IS NULL OR id NOT GLOB '*[^0-9]*'),
  looked_at TEXT NOT NULL,
  error TEXT,
  CHECK (id IS NULL OR error IS NULL)
);

-- The last look on a followed company's own site for its LinkedIn page (linkedin_page.ts fillLinkedInPages), by the
-- company's name: `url` is the careers link the look started from, and `outcome` what it found. A page found is stored
-- in the follow list (`linkedin_url`); `none` means the pages were read and link no LinkedIn page carrying the name, and
-- `unread` that no page could be read (robots.txt, an error). The look is made again when the careers link changes, or
-- once enough days have passed for its outcome (linkedin_page.ts RETRY_DAYS).
CREATE TABLE IF NOT EXISTS linkedin_page_looks (
  company TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  looked_at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('found', 'none', 'unread'))
);

-- A Telegram post's picture (telegram-search's `picture`): its link on Telegram's file host, which expires within hours,
-- and its shape as the post lays it out, so the page keeps its room before it loads. `file` is its name under
-- profile/pictures once pictures.ts saved it, which it does only for a job listed and not set aside; `error` says why a
-- save failed. The row goes with its job, and pictures.ts removes a file no row names.
CREATE TABLE IF NOT EXISTS job_pictures (
  job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  file TEXT,
  type TEXT,
  error TEXT
);

-- What the "check again" notice (recheck.ts) remembers: one row per notice, written when the app first opens this file.
-- `since` is that moment: only what an earlier version did before it is offered. `older` is 0 for a file
-- this version made, since no earlier version hid anything in it. `asked` holds, per group, when the person asked for it to be checked again and how many it had
-- then: { "<group>": { "at": "...", "total": 3 } }. What each group holds is read from the jobs and runs themselves.
CREATE TABLE IF NOT EXISTS rechecks (
  notice TEXT PRIMARY KEY,
  since TEXT NOT NULL,
  older INTEGER NOT NULL CHECK (older IN (0, 1)),
  asked TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(asked))
);

-- When the last look for new jobs that worked read its sources: the jobs first seen in between are what it found
-- (db/index.ts lastLook). One row, replaced by the next look.
CREATE TABLE IF NOT EXISTS last_look (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL
);

PRAGMA user_version = 1;
