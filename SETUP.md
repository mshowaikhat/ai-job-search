# Setup Guide

Step-by-step instructions for getting AI Job Search, Saudi edition running.

**On Windows, you do not need this guide to get started.** Run `install.ps1` and then `/setup`, as the [README](README.md#install-and-set-up) says. The script installs Git, Python, Bun and agent-browser for you, clones this repo, installs the privacy check and builds the app. Use this guide for the manual route on any system, for LaTeX, and for the details behind each step.

## 1. Prerequisites

### An AI agent: Claude Code or OpenCode

The chat commands run in [Claude Code](https://claude.com/claude-code) or [OpenCode](https://opencode.ai), and the app asks one of them to score jobs. `install.ps1` does not install either. Claude Code needs a Claude subscription or Anthropic API credits. See the [Claude Code docs](https://docs.anthropic.com/en/docs/claude-code) for how to install and sign in.

### Git

Any recent Git. On Windows, `winget install Git.Git` works.

### Python

Python 3.10 or newer runs the tools in `tools/`, the privacy check and the salary lookup. Check with:

```bash
python3 --version
```

On Windows, `py --version` is often the most reliable check. If your system exposes Python as `python` instead of `python3`, use `python` in the commands below.

### Bun

Bun is required. It runs the app and the two job readers this edition ships, `ats-search` and `linkedin-search`.

- macOS/Linux:

```bash
curl -fsSL https://bun.sh/install | bash
```

- Windows PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://bun.sh/install.ps1 | iex"
```

If you prefer a package manager, `winget install Oven-sh.Bun` also works on Windows.

### agent-browser (recommended)

Some company career pages show their jobs only to a real browser. The app reads those with agent-browser, a headless browser you never see. Without it those pages are skipped. `install.ps1` installs it as its last step, so a slow or failed browser download does not hold up the rest; run `agent-browser install` later to finish it. To install it yourself:

```bash
bun add -g agent-browser --ignore-scripts
agent-browser install
```

The second line downloads the browser it drives.

### LaTeX (for compiling CVs and cover letters)

The generated `.tex` files compile with a minimal LaTeX distribution plus about a dozen packages the templates use: about 220 MB, where a full TeX Live or MacTeX is several GB.

- **macOS and Linux:** [TinyTeX](#macos-and-linux-tinytex), below
- **Windows:** [Basic MiKTeX](#windows-basic-miktex), below

A full TeX Live, MacTeX or MiKTeX you already have works as is; skip to the smoke tests. When a compile hits a package the minimal install lacks (for example one a custom template adds), Claude installs it with `tlmgr` or `mpm` and re-compiles.

The CV compiles with `lualatex` (pdflatex often fails on modern MiKTeX installs with `fontawesome5` font-expansion errors). The cover letter compiles with `xelatex` because `cover.cls` requires `fontspec` for its custom Lato/Raleway fonts.

#### macOS and Linux: TinyTeX

A user-level TinyTeX install avoids a system-wide installer and does not require `sudo`. It installs to `~/Library/TinyTeX` on macOS and `~/.TinyTeX` on Linux, with the binaries in a platform folder under `bin/` (`universal-darwin`, `x86_64-linux`, `aarch64-linux`, ...). This block installs it, puts it on `PATH` for the current window, and appends the same line to your shell's startup file (`~/.zshrc`; for bash, `~/.bashrc` on Linux and your existing login profile on macOS) so new windows find `lualatex` and `xelatex` too:

```bash
curl -fsSL https://yihui.org/tinytex/install-bin-unix.sh -o /tmp/tinytex-install-bin-unix.sh
sh /tmp/tinytex-install-bin-unix.sh "" --no-path
TINYTEX_BIN="$(sh -c 'ls -d "$HOME"/Library/TinyTeX/bin/* "$HOME"/.TinyTeX/bin/* 2>/dev/null | head -n 1')"
case "$SHELL" in
  */zsh) RC="$HOME/.zshrc" ;;
  *) if [ "$(uname)" != Darwin ]; then RC="$HOME/.bashrc"
     elif [ -f "$HOME/.bash_profile" ]; then RC="$HOME/.bash_profile"
     elif [ -f "$HOME/.bash_login" ]; then RC="$HOME/.bash_login"
     else RC="$HOME/.profile"; fi ;;
esac
if [ -d "$TINYTEX_BIN" ]; then
  export PATH="$TINYTEX_BIN:$PATH"
  echo "export PATH=\"$TINYTEX_BIN:\$PATH\"" >> "$RC"
  lualatex --version
else
  echo "TinyTeX bin folder not found: check the installer output above" >&2
  false
fi
```

On a headless Linux server without a desktop, `xelatex` also needs fontconfig: `sudo apt install fontconfig` or your distribution's equivalent.

Then install the template dependencies:

```bash
tlmgr install \
  moderncv fontawesome5 fontawesome6 academicons import luatexbase pgf \
  titlesec textpos xltxtra xunicode cite realscripts needspace setspace
```

For BasicTeX/MacTeX, make sure the TeX binary directory is on `PATH` first (for example via `/Library/TeX/texbin`), then run the same `tlmgr install ...` command.

Quick smoke tests after setup:

```bash
cd cv && lualatex -interaction=nonstopmode -halt-on-error main_example.tex && cd ..

SMOKE_DIR="$(mktemp -d /tmp/ai-job-cover-smoke.XXXXXX)"
cp -R cover_letters/cover.cls cover_letters/OpenFonts "$SMOKE_DIR/"
cat >"$SMOKE_DIR/cover_smoke.tex" <<'EOF'
\documentclass[]{cover}
\begin{document}
\namesection{Test}{Candidate}{test@example.com}
\companyname{Example Company}
\companyaddress{123 Hiring Street\\Example City}
\currentdate{\today}
\lettercontent{Dear Hiring Manager,}
\lettercontent{This smoke test verifies that xelatex can load cover.cls and the bundled fonts.}
\closing{Sincerely,}
\signature{Test Candidate}
\end{document}
EOF
(cd "$SMOKE_DIR" && xelatex -interaction=nonstopmode -halt-on-error cover_smoke.tex)
```

#### Windows: Basic MiKTeX

Use the [Basic MiKTeX](https://miktex.org/download) installer (`basic-miktex-*.exe`). It ships a minimal package set and needs a couple of one-time settings before the stock templates compile.

By default, MiKTeX installs missing packages on demand but pops up a GUI prompt for each one. That blocks non-interactive terminals, including Claude Code's Bash tool. Turn it into a silent auto-install instead:

```powershell
initexmf --admin --set-config-value=[MPM]AutoInstall=1
initexmf --set-config-value=[MPM]AutoInstall=1
```

(Run the first line from an elevated/Admin PowerShell if you installed MiKTeX for all users; the second line covers a per-user install. Only one will apply, depending on how you installed it. Running both is harmless.)

If you'd rather not rely on on-the-fly installs at all (for example, for a fully offline compile later), pre-install the same package set the TinyTeX section above lists, using MiKTeX's package manager:

```powershell
mpm --admin --install=moderncv --install=fontawesome5 --install=fontawesome6 --install=academicons --install=import --install=luatexbase --install=pgf --install=titlesec --install=textpos --install=xltxtra --install=xunicode --install=cite --install=realscripts --install=needspace --install=setspace
```

Drop `--admin` if MiKTeX is installed for the current user only. If a package name doesn't resolve, `mpm --find=<name>` searches the repository for the correct name.

Quick smoke tests after setup (PowerShell):

```powershell
Set-Location cv; lualatex -interaction=nonstopmode -halt-on-error main_example.tex; Set-Location ..

$SmokeDir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP "ai-job-cover-smoke-$(Get-Random)")
Copy-Item cover_letters\cover.cls, cover_letters\OpenFonts -Destination $SmokeDir -Recurse
@'
\documentclass[]{cover}
\begin{document}
\namesection{Test}{Candidate}{test@example.com}
\companyname{Example Company}
\companyaddress{123 Hiring Street\\Example City}
\currentdate{\today}
\lettercontent{Dear Hiring Manager,}
\lettercontent{This smoke test verifies that xelatex can load cover.cls and the bundled fonts.}
\closing{Sincerely,}
\signature{Test Candidate}
\end{document}
'@ | Set-Content (Join-Path $SmokeDir "cover_smoke.tex")
Push-Location $SmokeDir; xelatex -interaction=nonstopmode -halt-on-error cover_smoke.tex; Pop-Location
```

### Optional: ATS text extraction (pypdf, then pdftotext)

`/apply` runs an ATS parseability check on the compiled CV: it extracts the PDF's text layer and verifies contact details, reading order, and keyword coverage the way an applicant-tracking system sees them.

The default extractor is **pypdf** (BSD, `pip install pypdf`). Poppler `pdftotext` remains an optional fallback:

- **macOS:** `brew install poppler`
- **Debian/Ubuntu:** `sudo apt install poppler-utils`
- **Windows:** `choco install poppler`

If a command still uses `pdftotext -layout`, it must pass `-enc UTF-8` as well. If **neither** extractor is available, `/apply` skips the mechanical check with a warning and falls back to a visual keyword review. Everything else works normally.

## 2. Get the repo

You do not need a fork. Clone this repository:

```bash
git clone https://github.com/mshowaikhat/ai-job-search.git
cd ai-job-search
python ui/scripts/privacy.py protect
cd ui
bun install --frozen-lockfile --ignore-scripts
bun run build
cd ..
```

`privacy.py protect` marks your profile files so git leaves them alone and installs a pre-commit check that refuses to commit them. `bun run build` builds the app. On Windows, `install.ps1` does all of this.

> **Keep your personal data out of public places.** `/setup` writes your name, contact details, employment history and salary expectations. It writes them to a private copy under `profile/`, which git ignores, and to files that the privacy check keeps out of every commit. You cannot push to this repository, so a plain clone cannot publish them. A GitHub fork of this repository is always **public**, because GitHub does not allow private forks of public repositories. If you fork to contribute a change, never commit or push your profile files, and read section 8 first.

To start the app by hand on any system, run `bun run serve` in `ui/` and open the address it prints (port 5180 unless `PORT` is set). On Windows, `powershell -NoProfile -ExecutionPolicy Bypass -File ui/scripts/start.ps1` starts it and opens it in your browser. Scheduled checks, notifications and the desktop shortcut are Windows only. The app is made and tested for Windows, and this edition does not test it on other systems.

## 3. Add job portals and install their CLI dependencies

This edition ships two portal CLIs under `.agents/skills/`, `ats-search` and `linkedin-search`, and no others. `ats-search` reads the careers pages of the companies you follow. `linkedin-search` is a copy of the community portal of the same name and is off until you turn it on. Where it comes from, why it is here and its risk are in the [README](README.md#linkedin).

More portal skills live in [community-portals](https://github.com/ai-job-search-dev/community-portals), one folder per board under `portals/<country>/` (LinkedIn and multi-market boards under `portals/global/`). For each board you want, ask your agent, swapping in its folder:

> Copy https://github.com/ai-job-search-dev/community-portals/tree/main/portals/dk/jobindex-search into `.agents/skills/` and show me its code and what it does. Once I confirm, run `python3 tools/install_portal_clis.py` (Windows: `python tools\install_portal_clis.py`).

`/setup` prints this prompt for the boards you name. To reinstall later, run from the repository root:

```bash
python3 tools/install_portal_clis.py   # Windows: python tools\install_portal_clis.py
```

It runs `bun install` in every portal CLI under `.agents/skills/*/cli/`. The CLIs are discovered, not listed, so a portal you copy from community-portals or add with `/add-portal` is included on a fresh clone. Every install runs with `--ignore-scripts`, and a CLI whose `package.json` declares an install-time lifecycle script, `trustedDependencies` or `workspaces`, or that has a `bunfig.toml` or `.npmrc` beside it, is skipped and reported rather than run. `--dry-run` shows what it would install.

For zero-dependency portals such as `linkedin-search` the install is optional. They run with plain `bun`, and `bun install` only pulls TypeScript dev types.

If your job board has no portal yet, generate one with `/add-portal`. It scaffolds the same CLI structure for any public portal and test-runs a live query before registering it. Then consider contributing it to community-portals.

## 4. Run the setup interview

Start your agent in the repository (`claude` for Claude Code, `opencode` for OpenCode), then run:

```
/setup
```

`/setup` asks, in English or Arabic, about your profile and everything the app reads: roles, stage, places (a region covers its cities), work mode, job types, pay, companies to follow, LinkedIn, the AI that scores jobs, the schedule, the browser and a desktop shortcut. It asks in short groups with a recommended answer for each; say "all at once" or "one at a time" to change that. The schedule, the browser and the shortcut come last as one summary of defaults to accept or change. Questions about how you work are asked by `/apply`, at your first application. A company site that asks apps to stay out of its job pages is skipped unless you allow it later, in Settings (Pages closed to apps) or with Read anyway on the company's row. With LinkedIn on and that search on, every company you follow is read on its careers page and on LinkedIn, on every check. A company with no careers page, or whose site only links to LinkedIn, can be followed on LinkedIn alone (say "LinkedIn" when it asks for a careers link). It saves your answers in `profile/setup-answers.json`, writes the app's files with `ui/scripts/setup_apply.ts`, and opens the app on your Inbox. Stop at any point and run `/setup` again to carry on. The questions are listed under "The questions, in order" in `.claude/commands/setup.md`.

For your profile it offers three ways in:

- **Send me your CV** (path B): share one CV by mentioning the file with `@` or pasting the text. It extracts it and asks for anything missing.
- **Read my `documents/` folder** (path A): add your CV, LinkedIn export, diplomas, references or past applications under `documents/`. It reads and cross-references them before proposing profile updates. This is best when you have several source files.
- **Questions** (path C): answer structured interview questions section by section.

All three produce the same result, fully populated profile files.

### What gets populated

Each file below is written to its copy under `profile/` (for example `profile/CLAUDE.md`), never to the tracked template. Claude Code redirects its reads and edits of the template to the copy. OpenCode reads `profile/` directly.

| File | Content |
|------|---------|
| `CLAUDE.md` | Your full candidate profile |
| `01-candidate-profile.md` | Structured education, experience, skills |
| `02-behavioral-profile.md` | Behavioral assessment |
| `04-job-evaluation.md` | Personalized skill match areas and career goals |
| `05-cv-templates.md` | Profile statement templates for your background |
| `07-interview-prep.md` | STAR examples from your experience |
| `cv/main_example.tex` | Your LaTeX CV with actual details |
| `search-queries.md` | Job search queries for `/scrape` |

### Re-running setup

You can update specific sections later:

```
/setup --section roles
/setup --section companies
/setup --section schedule
```

`--section roles` is especially useful as your priorities evolve. It reads your titles back and suggests related ones your skills fit.

## 5. Optional: Set up salary benchmarking

If you have salary data (from a survey, Glassdoor, or personal research):

1. **Option A:** Create `salary_data.json` manually in the repo root (see `tools/README_SALARY_TOOL.md` for the format)
2. **Option B:** Convert from Excel:
   ```bash
   pip install openpyxl
   python3 tools/convert_salary_excel.py path/to/salary-data.xlsx --source "My Salary Data 2025"
   ```

This creates `salary_data.json`, which the `/apply` workflow uses for salary benchmarking. If you skip this step, salary lookup is simply omitted.

## 6. Test the workflow

Find a job posting you're interested in, then:

```
/apply https://boards.greenhouse.io/acme/jobs/1234567
```

Or paste the job description directly:

```
/apply [paste job posting text here]
```

Claude will:
1. Evaluate the fit against your profile
2. Ask if you want to proceed
3. Draft a tailored CV and cover letter
4. Have a reviewer agent critique the drafts
5. Revise and present the final output

## 7. Compile your documents

After `/apply` creates the LaTeX files:

```bash
# Bash / zsh / Git Bash
cd cv && lualatex main_<company>_<role>.tex && cd ..
cd cover_letters && xelatex cover_<company>_<role>.tex && cd ..
```

```powershell
# PowerShell
Set-Location cv; lualatex main_<company>_<role>.tex; Set-Location ..
Set-Location cover_letters; xelatex cover_<company>_<role>.tex; Set-Location ..
```

These commands apply to the stock templates (moderncv CV, `cover.cls` cover letter). If you'd rather use your own template, run `/add-template`. It captures the template's compile engine, fonts, style rules and page limit, test-compiles it, and wires it into `/apply`. See "Customization" in the README.

## 8. Updates, and keeping your data private

**Update the app.** In the app, Settings has "Check for updates". It looks for a newer version and changes nothing. If there is one, it gives you a sentence to say to your AI agent in the app's folder, and the agent does the update and keeps your jobs, settings and changes. The app also looks once a day, when you open it, for a newer release and says so in a toast, once for each version, with "How" to open the Updates row. That look is one request to this project's public releases page and sends nothing about you. From a terminal, run this in the repository, in place of `git pull`:

```bash
python ui/scripts/privacy.py update --remote origin --branch master
```

`git pull` stops on your profile files. `update` backs up and hash-checks each one under `profile/backup/`, merges the new template into your file, protects it again, and records what it is doing in `profile/update-journal.json`, so a run that stopped halfway picks up where it left off. If `git pull`, `git merge` or a branch switch already stopped with "commit your changes or stash them" and names a profile file, run the same command. Do not stash, commit or `git checkout` a profile file by hand.

**Keep your personal data private.**

- Your real profile lives under `profile/` and in the profile files that `ui/scripts/profile_paths.json` lists. Git skips them, and a pre-commit check refuses any commit that holds them, `profile/`, the job tracker, `seen_jobs.json`, database files, generated CVs and cover letters, or a line with your name from `CLAUDE.md`. `python ui/scripts/privacy.py check` reports a problem and `python ui/scripts/privacy.py protect` fixes it.
- Tracked files are public. This repository is public, and a fork of it is always public. Commit only your own changes to the code. Never commit anything from your profile.
- You need no remote copy of your profile. If you want a backup, keep it somewhere private, such as a private repository that is not the one the app updates from. Close the app before you copy, and copy the whole `profile/` folder: while the app runs, its newest changes are in `profile/jobs.db-wal`, not yet in `jobs.db`. The app's update follows the remote that the checked-out branch tracks, so leave `origin` pointing at this repository.

**Compare with the original project (optional).** This edition began as a copy of [AI Job Search](https://github.com/ai-job-search-dev/ai-job-search) at 1.7.4 and does not merge from it automatically. To see what the original has changed, add it as a remote and run the two report-only tools. They never merge or push.

```bash
git remote add upstream https://github.com/ai-job-search-dev/ai-job-search.git
git fetch upstream
python3 tools/check_upstream_updates.py
python3 tools/upstream_triage.py --remote upstream
```

`check_upstream_updates.py` lists which framework files carry a newer `framework_version` upstream. `upstream_triage.py` sorts the commits you lack into "worth reviewing" and "probably skip". A scheduled workflow, `.github/workflows/upstream-watch.yml`, runs the second one every Monday and keeps the result in one open issue titled "Upstream sync watch". Port a change by hand and review it first, because a change can apply cleanly and still be wrong for this edition.

**Tracked placeholders under a personal-data ignore rule.** If you keep a tracked placeholder in a folder that `.gitignore` covers for personal data, `tools/security_guards.py` refuses it unless it is listed in `.github/security-guards-local.txt` as a `!path` line. The original's [SETUP.md](https://github.com/ai-job-search-dev/ai-job-search/blob/master/SETUP.md) has the full rules for that file.

## Troubleshooting

### "salary_data.json not found"
This is expected if you haven't set up salary benchmarking. The `/apply` workflow skips this step automatically.

### The app does not open, or says another copy is running
Run `powershell -NoProfile -ExecutionPolicy Bypass -File ui/scripts/start.ps1` in the repository. It says what is wrong. If another program uses port 5180, close it or set the `PORT` environment variable to a free number. If another copy of the app is running from another folder, close its window (it shows on the taskbar) and try again.

### Job search CLI tools not working
Make sure Bun is installed and you ran `python3 tools/install_portal_clis.py` after copying a portal into `.agents/skills/`. The tools need network access to fetch job listings. If LinkedIn gives no jobs, see [LinkedIn](README.md#linkedin): it is off until you turn it on, and LinkedIn can block your connection from its job pages for a while.

### Company pages that show no jobs
Some career sites show their jobs only to a real browser. Make sure agent-browser is installed (section 1). A few sites refuse a headless browser too. The Companies screen says which companies it could not read, and `/add-ats` adds a reader for a company whose site runs on a system `ats-search` cannot read yet.

### LaTeX compilation errors
- CV: uses `lualatex` (pdflatex often fails on modern MiKTeX with `fontawesome5` font-expansion errors; lualatex handles the same sources cleanly)
- Cover letter: uses `xelatex` (for custom fonts in `OpenFonts/fonts/`)
- Make sure your LaTeX distribution includes the `moderncv` package

### Fonts not found in cover letter
The cover letter template expects fonts in `cover_letters/OpenFonts/fonts/`. Make sure this directory exists and contains the Lato and Raleway font files.

### Permissions
Claude Code's shared permissions live in `.claude/settings.json`: an `allow` list scoped to the exact commands the workflow runs, an `ask` list that always prompts before the permission-defining files are edited or `git push` runs, and a `deny` list that blocks upload-shaped shell and reads of credential files. [SECURITY.md](SECURITY.md) has the full table. If you have an older `.claude/settings.local.json` that pre-approves broad commands such as `Bash(curl:*)`, delete it or trim it to your own overrides. It applies on top of `settings.json`.
