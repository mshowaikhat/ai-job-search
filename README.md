<p align="center">
  <img src="assets/readme/hero.svg" alt="AI Job Search. Pip the courier bird carries an application along a flight path to its destination. The job search that runs on your machine." width="100%">
</p>

<p align="center">
  <a href="https://github.com/mshowaikhat/ai-job-search/actions/workflows/ci.yml"><img src="https://github.com/mshowaikhat/ai-job-search/actions/workflows/ci.yml/badge.svg" alt="CI" height="20"></a>
  &nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2A9D8F?style=flat" alt="MIT license" height="20"></a>
</p>

<p align="center">
  <b>AI Job Search, Saudi edition</b><br>
  A job search for Saudi Arabia that runs on your own Windows computer, in English and Arabic.<br>
  An app finds and scores new jobs. Chat commands in Claude Code or OpenCode<br>
  evaluate postings, tailor your CV, write cover letters and prepare you for interviews.
</p>

<p align="center">
  <a href="#what-this-edition-is"><b>What it is</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#credit"><b>Credit</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#install-and-set-up"><b>Install</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#commands"><b>Commands</b></a>
  &nbsp;&nbsp;&nbsp;
  <a href="SETUP.md"><b>Setup guide</b></a>
</p>

> [!NOTE]
> This is an independent open-source project. It is not affiliated with, endorsed by, sponsored by or maintained by Anthropic. Anthropic and Claude Code are named only to describe the tools it works with.

## What this edition is

AI Job Search, Saudi edition is for people looking for work in Saudi Arabia, including graduates and people who read Arabic. It adds a small app that runs on your own Windows computer to the AI Job Search chat commands. The app finds jobs on the careers pages of the companies you follow and, if you turn it on, on LinkedIn. It reads each posting. The AI agent you already use, Claude Code or OpenCode, scores it against your profile and says why it fits and what is missing, in English or Arabic as you read. You save the ones you like to a Tracker that follows each application through To review, Preparing, Applied, Interview and Offer. Everything works in English and in Arabic, right to left, in two themes that each come in light and dark.

<p align="center">
  <img src="assets/showcase/hero.webp" alt="The AI Job Search app showing the Inbox in English, with a 91 point strong match for an AI engineer role open beside the list, and the same Inbox in Arabic behind it, laid out right to left." width="100%">
</p>

- **Graduate programs and Tamheer** are their own kinds of job. A row carries the kind as a mark and, when the posting states a closing day, says when it closes. Preferences lets you keep or set aside each kind.
- **The app learns from what you remove.** On the toast after you remove a job you can say why. When several removals share something, Preferences proposes a rule under "Learned from you". Nothing is set aside until you accept it.
- **You can stop scoring** while it runs, with Stop, and **pause scheduled checks** from Settings for a week, two weeks, a month or until a day you pick.

Your profile, jobs and tracker are files on your computer. There is no account and no server run by this project. Four things leave the computer. The app reads the career pages of the companies you follow, and LinkedIn if you turn it on. It sends the name of a company you ask it to find to DuckDuckGo, to look for the company's careers page. And it sends each job's text and your profile to the AI agent you chose, in order to score it. When you tailor a CV or use the chat beside it, your profile, the job and your messages go to Claude Code; for a job with no posting, Claude searches the web for the role if you ask it to.

<p align="center">
  <img src="assets/showcase/walkthrough.gif" alt="AI Job Search, Saudi edition, in 21 seconds: Find new jobs, the jobs fill in with scores, one job opens to show why it fits and what is missing, it is saved, and it moves through its stages in the Tracker." width="100%">
</p>

<p align="center">
  <sub>Watch the full walkthrough, <a href="assets/showcase/walkthrough.mp4">83 seconds with sound</a>, <a href="assets/showcase/walkthrough-silent.mp4">without sound</a>, or <a href="assets/showcase/walkthrough-ar.mp4">بالعربية</a>.</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top"><a href="assets/showcase/inbox.webp"><img src="assets/showcase/inbox.webp" alt="The Inbox: new jobs scored by fit on the left, from Strong match to Worth a look, and the open job with its 91 score, reasons and posting on the right." width="420"></a><br><sub>Inbox. Each job is scored, as Strong match, Good match or Worth a look, with the reasons it fits and what is missing.</sub></td>
    <td width="50%" valign="top"><a href="assets/showcase/inbox-ar.webp"><img src="assets/showcase/inbox-ar.webp" alt="The same Inbox in Arabic, right to left, with the list on the right and the open job beside it, its score and reasons in Arabic." width="420"></a><br><sub>The Inbox in Arabic, right to left.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><a href="assets/showcase/programs.webp"><img src="assets/showcase/programs.webp" alt="The Inbox with the Programs filter on, showing a graduate program and a Tamheer placement, each with its kind and closing day." width="420"></a><br><sub>Programs. Graduate programs and Tamheer, with the day each closes.</sub></td>
    <td width="50%" valign="top"><a href="assets/showcase/tracker.webp"><img src="assets/showcase/tracker.webp" alt="The Tracker in dark mode, with jobs grouped from To review to Interview and a job at the interview stage open, its interview day shown." width="420"></a><br><sub>Tracker, in dark mode. To review, preparing, applied, interview, offer.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><a href="assets/showcase/companies.webp"><img src="assets/showcase/companies.webp" alt="The Companies screen in the Linen theme: six followed companies, one with no list of jobs found at its careers link, and four suggestions of companies to follow." width="420"></a><br><sub>Companies, in the Linen theme. Followed companies and suggestions.</sub></td>
    <td width="50%" valign="top"><a href="assets/showcase/preferences.webp"><img src="assets/showcase/preferences.webp" alt="Preferences, opened from Fewer like this on a job. What you are looking for is on the left. On the right, Learned from you offers rules that set similar jobs aside, each with Set aside to accept it." width="420"></a><br><sub>Preferences, reached from "Fewer like this" on a job. Learned from you proposes rules.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><a href="assets/showcase/settings.webp"><img src="assets/showcase/settings.webp" alt="Settings: how often to look for jobs with a Pause link, LinkedIn, the browser window, which AI scores jobs, language, theme and updates." width="420"></a><br><sub>Settings: schedule and pause, LinkedIn, the AI that scores, language and theme.</sub></td>
  </tr>
</table>

Every company, job and posting in these pictures is made up. They are taken from the app running on invented data (`ui/scripts/showcase_data.ts`), not from a real person's search. To take them again, run `cd ui && bun scripts/showcase.ts stills` and `bun scripts/showcase.ts walkthrough`, then `python ui/scripts/showcase_assets.py` from the repo root.

## Credit

This edition is built on [AI Job Search](https://github.com/ai-job-search-dev/ai-job-search) by Mads Lorentzen and its contributors, under the MIT license. This repository is a standalone copy of it. It is not a GitHub fork and it is not an official release of the original.

**Kept from the original.** The chat commands and the workflow behind them (`/setup`, `/scrape`, `/rank`, `/apply`, `/interview`, `/outcome` and the rest, listed under [Commands](#commands)), the fit evaluation, the drafter and reviewer pipeline, the CV and cover letter templates, the rules for treating postings as untrusted input, and the Pip mascot artwork. `/setup` was rewritten for this edition. The other commands carry small changes for it.

**Added by this edition.**

- The local app in `ui/`: Inbox, Tracker, Companies, Preferences and Settings, in English and Arabic, with a one-page CV for any job and a chat to change it.
- `install.ps1`, which sets up everything on Windows with one script.
- A reader for company careers pages, `ats-search`, with `/add-ats` to add a reader for another applicant tracking system.
- LinkedIn as an opt-in job source. See [LinkedIn](#linkedin).
- Scheduled checks with one notification, and scoring with Claude Code or OpenCode.
- A check that keeps your profile files out of every git commit (`ui/scripts/privacy.py`).

**Support the original author.** If the original project helps you, star it or contribute to it at [ai-job-search-dev/ai-job-search](https://github.com/ai-job-search-dev/ai-job-search). Its README holds the full text of the parts this README shortens.

`LICENSE` is the original MIT license with its original copyright line. It covers this edition too.

## Install and set up

You need Windows 10 or 11 with winget (the App Installer from the Microsoft Store, already there on current Windows), and an AI agent: [Claude Code](https://claude.com/claude-code) or [OpenCode](https://opencode.ai). Claude Code needs a Claude subscription or Anthropic API credits. `install.ps1` does not install the agent. It tells you if none is found.

**1. Install.** One script installs what is missing among Git, Python (through uv), Bun and agent-browser, for your user only and with no admin rights. It clones this repo into `ai-job-search` in your user folder, installs the privacy check and builds the app. On a clean PC with a fast connection it takes about a minute and a half. Install it either way:

- **Run the script yourself.** Open Windows PowerShell from the Start menu, paste this line and press Enter:

  ```powershell
  irm https://raw.githubusercontent.com/mshowaikhat/ai-job-search/master/install.ps1 -OutFile "$env:TEMP\install.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\install.ps1"
  ```

- **Ask your AI agent**, if it runs in its own terminal window: in Claude Code or OpenCode, say: *Install AI Job Search from https://github.com/mshowaikhat/ai-job-search by running its install.ps1.* This does not work from the Claude desktop app: Windows keeps what is installed from inside an app in that app's own folder, where AI Job Search cannot use it. There the script stops at once and gives you the line above to run in Windows PowerShell.

The last step downloads the browser agent-browser drives, about 300 MB. On a slow connection it takes a while and shows its progress: leave the window open, since a failed download is tried again by itself. If it still fails, everything else is installed and `/setup` works. The script then says what is missing and that `agent-browser install` downloads it later.

Running it again only checks. It changes nothing that is already set up.

**2. Run `/setup`.** Open Claude Code or OpenCode in the `ai-job-search` folder and type `/setup`. In about 15 minutes it builds your profile from your CV and asks what the app needs, in short groups of questions with a recommended answer for each (say "one at a time" if you prefer them singly). That is the roles and stage you want, cities or whole regions (a region covers its cities), work mode, job types, the companies to follow (it finds their careers pages itself), LinkedIn and which AI scores jobs. The last choices (the schedule, the browser, a desktop shortcut) come as one summary of defaults to accept or change. It reads your language from your first message, and it leaves the questions about how you work to `/apply`. It ends by opening the app on your Inbox. Until setup is done the app has nothing to show, so install does not open it.

**Your personal data stays out of git.** `/setup` writes your profile to a private copy under `profile/`, which git ignores, and a check installed with the app refuses any commit that holds it. You do not need a fork, and a fork of this repo would be public. Keep any copy of your profile somewhere private. [SETUP.md, section 8](SETUP.md#8-updates-and-keeping-your-data-private) has the details.

**While the app runs**, a small window with the app's icon sits on the taskbar and says the app is running. It has Open and Stop, and closing it stops the app. Open the app again from the shortcut on your desktop (if you asked for one) or by asking your agent to open the AI Job Search app. `/setup --section <name>` changes one answer later, for example `/setup --section companies`.

**Scheduled checks** are set up when `/setup` asks, and changed later in Settings. They run only while the PC is on and you are signed in. A check missed while the PC was off runs the next time you sign in.

**To remove the schedule**, open a normal PowerShell window (not a terminal inside the Claude desktop app, which cannot reach the Windows setting that lets the app send notifications) and run:

```powershell
cd $HOME\ai-job-search\ui
bun run schedule remove
```

This removes the scheduled task and the app's notifications from Windows.

**Updates.** In Settings, "Check for updates" looks for a newer version and changes nothing. If there is one, it gives you a sentence to say to your AI agent in the app's folder, and the agent updates the app and keeps your jobs, settings and changes. The app also looks once a day, when you open it, for a newer release. If there is one, a toast says so once for that version, and "How" opens Settings at the Updates row. The look is one request to this project's public releases page. It sends nothing about you, and the app never updates itself. To update from a terminal, run `python ui/scripts/privacy.py update --remote origin --branch master` in the folder. Use it in place of `git pull`, which stops on your profile files. After an update your agent also tells you what changed since the version you last used and asks, in one message, about each new feature that fits your settings. It changes nothing without your yes, and you can answer not now or never.

**Other systems.** The app is made and tested for Windows. On macOS or Linux the chat commands work, and [SETUP.md](SETUP.md) has the manual steps, including how to start the app with `bun run serve`. Scheduled checks, notifications and the desktop shortcut are Windows only.

**LaTeX** is needed to turn a CV and cover letter into PDFs. `/apply` offers to install TinyTeX the first time, for your Windows user only. [SETUP.md](SETUP.md#latex-for-compiling-cvs-and-cover-letters) has the steps if you prefer to do it yourself.

## Commands

The chat commands are the original project's, kept as they are. `/setup`, `/scrape` and `/apply` form the core workflow. The rest extend it once your profile is in place.

<p align="center">
  <img src="assets/readme/route.svg" alt="The workflow in order: /setup builds your profile, /scrape finds new postings, /rank shortlists the fits, /apply tailors a CV and cover letter, /interview preps every round, /outcome tracks each result." width="100%">
</p>

| Command | What it does |
|---|---|
| **`/setup`** | Builds your profile and sets up the app. See [Install and set up](#install-and-set-up) |
| **`/scrape`** | Searches the installed job portals for postings that match your profile |
| **`/apply`** | Evaluates fit, then drafts, reviews and compiles a tailored CV and cover letter |
| `/rank` | Batch-scores a scrape into a ranked shortlist |
| `/interview` | Builds a stage-specific prep pack and runs a mock interview |
| `/outcome` | Records results, archives what you sent, and drafts follow-ups |
| `/gmail-sync` | Proposes application status updates from your Gmail |
| `/notion-sync` | Publishes a read-only view of your pipeline to Notion |
| `/html-report` | Generates an offline dashboard of your applications |
| `/expand` | Adds competencies found in your public profiles and course syllabi |
| `/upskill` | Maps your skill gaps and builds a learning plan |
| `/add-template` | Registers your own CV or cover letter template |
| `/add-portal` | Generates a search skill for a job board in your market |
| `/add-ats` | Adds a reader for a followed company's applicant tracking system. Added by this edition |
| `/reset` | Wipes profile data or documents. See [Customization](#customization) |

Each command's steps are written in `.claude/commands/<name>.md` (`/scrape` and `/upskill` are skills under `.claude/skills/`). The [original README](https://github.com/ai-job-search-dev/ai-job-search#commands) describes each command in full.

### Tailor CV

Press **Tailor CV** on a job in the Inbox or Tracker. Claude writes a one-page CV for that job from your `/setup` profile, picking and rewording what suits it and never adding what is not there. Beside it is a chat: ask for any change in your own words, or click a sentence on the CV and type over it. The **ATS score** tab shows what the job asks for and your CV does not say, and **Interview me** has Claude ask you about it, one question at a time. A new fact is shown to you first, and only **Save** writes it to your profile. Download the result as a PDF. The CV is always in English, and this needs Claude Code; Settings has the chat's model.

Use it for a quick one-page CV. Use `/apply` for a full application: fit evaluation, a two-page LaTeX CV, a cover letter and interview preparation.

<table>
  <tr>
    <td width="50%" valign="top"><a href="assets/showcase/cv.webp"><img src="assets/showcase/cv.webp" alt="Tailor CV: a one-page CV for a frontend job on the left, and the chat beside it, where the person asked for a shorter CV and a new fact waits for Save or Skip." width="420"></a><br><sub>The CV and its chat. A new fact is saved only when you press Save.</sub></td>
    <td width="50%" valign="top"><a href="assets/showcase/cv-score.webp"><img src="assets/showcase/cv-score.webp" alt="The ATS score tab: 69, the terms the job asks for and the CV does not say, with the Interview me button, then the terms found and the page checks." width="420"></a><br><sub>ATS score. What is missing, and Interview me to fill it.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><a href="assets/showcase/cv-ar.webp"><img src="assets/showcase/cv-ar.webp" alt="The ATS score tab in Arabic, right to left, with the chat in Arabic on the left." width="420"></a><br><sub>In Arabic, right to left. The CV stays in English.</sub></td>
    <td width="50%" valign="top"><a href="assets/showcase/cv-dark.webp"><img src="assets/showcase/cv-dark.webp" alt="The CV and its chat in dark mode, with the CV page itself still white." width="420"></a><br><sub>Dark mode. The page stays white, as it prints.</sub></td>
  </tr>
</table>

### How `/apply` works

<p align="center">
  <img src="assets/readme/apply.svg" alt="A job posting passes an integrity gate and fit evaluation, then loops through draft, review, revise, and compile plus inspect until the CV is exactly two pages, the cover letter one page, and the ATS text layer is checked." width="100%">
</p>

`/apply` runs a drafter and reviewer workflow with mandatory PDF compilation:

1. **Parse** the job posting, from a URL or pasted text. It first passes an integrity gate that looks for hidden text, invisible characters, instruction-shaped lines and hidden links.
2. **Evaluate fit** against your profile: skills, experience, culture, location and career alignment.
3. **Draft** a tailored CV and cover letter in LaTeX.
4. **Review.** A second agent with a fresh context researches the company and critiques the drafts.
5. **Revise** from the reviewer's feedback.
6. **Compile and inspect** both PDFs: `lualatex` for the CV and `xelatex` for the cover letter. Claude reads the rendered pages and iterates until the CV is exactly 2 pages with no orphaned entry titles and the cover letter is exactly 1 page.
7. **ATS-check the CV.** It extracts the PDF's text layer and checks contact details, reading order and the posting's keyword coverage. Keywords your profile supports are added. Gaps stay visible and are never stuffed.
8. **Present** the result with a verification checklist.

Every claim in the CV and cover letter is checked against your actual profile. The workflow does not invent skills or experience.

> [!WARNING]
> Postings are treated as untrusted input. The workflow follows no instructions embedded in them and fetches no links from their body. This is an instruction-level defense, not a sandbox. On an unfamiliar job board, skim what was fetched and written before you send anything. Details are in [SECURITY.md](SECURITY.md).

## Customization

**Your profile files.** `/setup` writes your profile into a private copy under `profile/`, which git never commits. If you would rather edit by hand, edit that copy, not the tracked templates:

| File | What to change |
|------|---------------|
| `profile/CLAUDE.md` | Your full profile (name, education, experience, skills, goals) |
| `01-candidate-profile.md` | Structured version of your CV data |
| `02-behavioral-profile.md` | Your behavioral assessment or self-assessment |
| `04-job-evaluation.md` | Skill match areas, career goals, motivation filters |
| `05-cv-templates.md` | Profile statement templates for different role types |
| `07-interview-prep.md` | Your STAR examples from actual experience |
| `search-queries.md` | Job search queries for your skills and location |

The numbered files and `search-queries.md` live under `.claude/skills/`, and each has its copy under `profile/` at the same path. `ui/scripts/profile_paths.json` lists them all.

**Change one answer later.** For example `/setup --section roles` re-runs the questions about the roles you target. To change what the app reads, use `/setup --section <name>` or the app's own Preferences, Settings and Companies screens. Do not edit `profile/preferences.json` or `profile/followed_companies.json` by hand.

**Your own CV or cover letter template.** The stock CV uses [moderncv](https://ctan.org/pkg/moderncv) (banking style). The stock cover letter uses `cover.cls` with Lato and Raleway fonts. To use another template, in LaTeX, [Typst](https://typst.app/) or any toolchain that compiles to PDF from the command line, run `/add-template`. It captures the compile command, fonts, style rules and page limit, runs a test compile and wires the template into `/apply`. `/add-template --list` shows registered templates, `--use <name>` switches, and `--use default` returns to the stock ones.

**Evaluation criteria.** Deal-breakers and preferences in your profile are free text, and the fit evaluation scores against whatever you put there. Languages are handled in a structured way. `/setup` records every language you work in and your level, and a posting that requires a language you have not declared is rejected, while one that asks for a higher level than you declared is flagged for your judgment.

**Salary benchmarking** works with any salary data you give it, for example a survey or an export. See `tools/README_SALARY_TOOL.md` for the format. With no data the salary step is skipped.

**Starting over.** `/reset profile` clears your profile files and keeps the framework rules, `/reset documents` deletes files from `documents/`, and `/reset all` does both. It shows exactly what will be deleted and asks you to type `RESET` first.

## Job sources

This edition ships two portal readers under `.agents/skills/`. Each is a command line tool that the app and `/scrape` run.

- **`ats-search`** reads the careers pages of the companies you follow, straight from their applicant tracking system (Greenhouse, Workable, SmartRecruiters, Pinpoint, SuccessFactors, Oracle, Workday, Breezy HR, Recruitee, Teamtailor, Rippling and others). It was written for this edition. A plain fetch comes first, and a headless browser is used when a site needs one.
- **`linkedin-search`** reads LinkedIn's public job listings. It is off until you turn it on. See below.

A company site whose `robots.txt` asks apps to stay out of its job pages is not read unless you allow it. You can allow one company (Read anyway, on its row in Companies) or all of them (Settings, Pages closed to apps). The app then reads the page through a hidden browser, and the site may block your connection for a while. A page that asks for a human check is still left to you.

Boards for other markets live in [community-portals](https://github.com/ai-job-search-dev/community-portals), one folder per board, owned by the people who use it. To add one, ask your agent to copy its folder into `.agents/skills/`, read its code with you, and then run `python tools/install_portal_clis.py`. The copy step is manual on purpose, so that you read the code first. If your board has no portal yet, run `/add-portal`.

### LinkedIn

**Where it comes from.** `.agents/skills/linkedin-search` is a copy of `portals/global/linkedin-search` in [community-portals](https://github.com/ai-job-search-dev/community-portals), copied from its commit `24c1763`. Credit for it goes to that project's contributors. The code and tests are the same as the community version except five small changes. In plain-text output the company, place and date are written as words ("stc in Riyadh, posted 2026-11-28") instead of with dot separators. When LinkedIn answers a search with its sign-in page and no cards, the JSON output says so with `"signin": true` in `meta`, so the app counts the search as refused instead of empty. A `--print-sent` switch prints the moment each request is sent on stderr, each retry included; the app sends it, counts the 2 s between two LinkedIn requests from those moments, not from when it started the CLI, and counts each retry as a request LinkedIn refused. A `--company-id` switch on `search` asks for one company's jobs by its LinkedIn id, with no keywords. A `company` command reads a company's LinkedIn page and prints that id. The JSON output is otherwise unchanged. Its `SKILL.md` adds Saudi examples, Arabic trigger phrases and notes on the opt-in.

**Why it ships in this repo.** The app finds portal readers only in `.agents/skills/` on your computer, and runs them from there. Neither `install.ps1` nor the app downloads portal code from anywhere, because a portal runs against your career data and you should be the one to bring it in. So the reader the Find new jobs button and `bun run refresh` call has to be in the repo.

**The risk, and why it is off.** LinkedIn's User Agreement does not allow automated access, and its `robots.txt` disallows `/jobs-guest/`, the pages this reads, for every crawler. LinkedIn may block your connection from those pages for a while. The tool never uses your LinkedIn account, but it is for your own personal use at low volume. Do not use it commercially or to collect data in bulk. It is off in two places. `/scrape` skips it while `enabled: false` is set in its `SKILL.md`. The app's refresh runs it only when `/setup` or Settings has set `"linkedin": { "enabled": true }` in `profile/preferences.json`. `/setup` recommends leaving it off and explains the risk before you choose. If you turn it on, you accept that risk.

**Followed companies and LinkedIn.** With LinkedIn on and the search of the companies you follow on, every company you follow is read on its careers page and also on LinkedIn, on every check. Many Saudi companies post on LinkedIn first and update their own site late. The same job found on both shows once, at its careers link. A LinkedIn block or failure never hides what the careers page listed, and the requests to LinkedIn are spaced out. When the company's LinkedIn page is known (`linkedin_url` in `profile/followed_companies.json`, kept when `/setup` or the Companies screen finds it, or when a check finds that every LinkedIn job under the company's name links one page), LinkedIn is searched by that page's own id, once for the whole country, and your places are applied to its jobs as to any other source's. Without a page, or when the page gives no id, it is searched by name in your places. With LinkedIn off, only the careers page is read. You can turn LinkedIn off for one company with "Don't read on LinkedIn" in its menu on the Companies screen. A company with no careers page, or whose site only links to LinkedIn, can be followed on LinkedIn alone, in `/setup` or on the Companies screen, and is not read while LinkedIn is off.

## Where things live

<details>
<summary>Show the repository layout</summary>

```
ai-job-search/
├── CLAUDE.md                          # Profile template and workflow rules (your real copy is in profile/)
├── AGENTS.md                          # Points any agent at the specs above
├── install.ps1                        # One-script Windows install
├── opencode.json                      # OpenCode setup, generated from .claude/ by tools/opencode_sync.py
├── .claude/
│   ├── commands/                      # One file per chat command (setup, apply, rank, interview, ...)
│   ├── skills/
│   │   ├── job-application-assistant/ # Core application skill and the 01-07 profile files
│   │   ├── job-scraper/               # /scrape orchestration
│   │   └── upskill/                   # /upskill skill gap analysis and learning plan
│   ├── agents/                        # Read-only helpers: posting-fetcher, posting-scorer, application-reviewer
│   ├── rules/                         # Rules Claude Code loads in every chat
│   └── settings.json                  # Claude Code permissions (shared, scoped)
├── .opencode/agents/                  # The same helpers for OpenCode
├── .agents/skills/                    # ats-search and linkedin-search, plus any portal you copy in
├── ui/                                # The app: server/, src/, scripts/ and test/
├── profile/                           # Your answers and your real profile copy (created by /setup, never committed)
├── assets/                            # README artwork and the app screenshots in showcase/
├── cv/                                # moderncv LaTeX template
├── cover_letters/                     # cover.cls, an example letter and the Lato and Raleway fonts
├── templates/                         # Custom templates registered with /add-template
├── documents/                         # Your source documents for /setup and /expand
├── tools/                             # Python helpers: posting_guard, rank_state, verify_pdf, html_report, ...
├── tests/                             # Python tests for tools/, install.ps1 and the repo's own rules
├── salary_lookup.py                   # Salary benchmarking (bring your own data)
├── .github/                           # CI, issue and pull request templates
├── SECURITY.md                        # How to report a problem, and what the app does with your data
└── SETUP.md                           # Setup guide, including the manual steps
```

</details>

## Contributing and reporting problems

Report a bug in this edition, such as the app, `install.ps1`, `/setup` or the Saudi and Arabic parts, in [this repository's issues](https://github.com/mshowaikhat/ai-job-search/issues). A bug in a chat command that works the same way in the original project belongs in the [original repository](https://github.com/ai-job-search-dev/ai-job-search/issues). Job boards for other markets go to [community-portals](https://github.com/ai-job-search-dev/community-portals). [CONTRIBUTING.md](CONTRIBUTING.md) says which is which and how to send a change. Report a security problem as [SECURITY.md](SECURITY.md) describes.

## Acknowledgements

- [Mads Lorentzen](https://github.com/ai-job-search-dev/ai-job-search) and the contributors to the original AI Job Search, which this edition is built on
- The contributors to [community-portals](https://github.com/ai-job-search-dev/community-portals), for the LinkedIn reader
- [Mikkel Krogholm](https://github.com/mikkelkrogsholm) ([skills repo](https://github.com/mikkelkrogsholm/skills)), credited by the original for the job search CLI skills
- [Claude Code](https://claude.com/claude-code) by [Anthropic](https://anthropic.com)

## License

MIT. See [LICENSE](LICENSE).

<p align="center">
  <img src="assets/mascot/pip_flight_loop.gif" alt="Pip, the courier bird" width="120"><br>
  <sub>Pip delivers. Good luck out there.</sub>
</p>
