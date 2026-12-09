<p align="center">
  <img src="docs/assets/hero.png" alt="easel — a calmer front door to Canvas" width="100%">
</p>

<h1 align="center">easel</h1>

<p align="center">
  <em>A read-only, context-lean command line for Canvas and Moodle — built for study, and for the agents that help you study.</em>
</p>

---

`easel` turns Canvas or Moodle into something you can actually live in from the terminal: deadlines, marks, module
content, announcements, discussions, embedded PDFs, and your library — as compact text a human can scan,
or lean JSON a Claude Code agent can read.

It is **read-only by design.** It only ever asks your learning platform for information; it can never submit
work, take a quiz, post, or change anything in your account. That is enforced in the code — the HTTP client
exposes `GET` only, and the Moodle client can only call a fixed allowlist of read functions — not just
promised in a README.

```
$ easel today
Due soon
  Fri, 12 Sep, 12:00 pm · 9d · ABC101 · Assignment 2 · PROCTORED hands-off
Missing
  no missing submissions reported
Announcements
  03 Sep, 10:00 am · XYZ200 · Week 5 lecture notes are up
  02 Sep, 09:00 am · ABC101 · Drop-in help session this week

$ easel marks
ABC101 · 75.0% current grade (graded so far) · 15.0% of final locked in
XYZ200 · 68.0% current grade (graded so far) · 10.0% of final locked in
ABC101 · Quiz 1        · 15/20 · 75.0% · pass
XYZ200 · Assignment 1  · 17/25 · 68.0% · pass
```

> Illustrative output — subjects and figures are placeholders.

## Install

**Quick install (macOS)** — installs Node.js if you don't have it, installs easel, and runs the setup
wizard, all in one go:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/vincenthopf/easel/main/setup.sh)"
```

**Manual** — requires **Node.js 20+**, then install globally so the `easel` command is on your PATH:

```bash
npm install -g @vincenthopf/easel
# or: pnpm add -g @vincenthopf/easel
```

Check it worked:

```bash
easel --version   # → @vincenthopf/easel/x.y.z
```

<details>
<summary>Run from source instead</summary>

```bash
git clone https://github.com/vincenthopf/easel.git && cd easel
pnpm install && pnpm build
node dist/entry.js --version
```
</details>

## Get started

Run the wizard once:

```bash
easel init
```

It asks for your university's Canvas or Moodle address (e.g. `moodle.youruni.edu`), works out which platform
the site runs, and then:

- **Canvas:** opens your Canvas settings page. Choose **New Access Token**, copy it, and press Enter. easel
  reads the token from your clipboard.
- **Moodle:** opens a Moodle page that issues the token the Moodle mobile app uses. Right-click **Click here
  to launch the app**, choose **Copy Link**, and press Enter. This works with university sign-in (SSO).

Last, it asks for an optional **library URL** for `easel library`.

It saves everything to a private file at **`~/.config/easel/.env`** (permissions `600`) and confirms the
token works by greeting you by name. Because the config lives in your home folder, `easel` then runs from
**any directory**. Re-run `easel init` anytime to update a value (it pre-fills what you have, token masked).

Then you're off:

```bash
easel whoami        # confirm the account
easel today         # today's briefing
```

<details>
<summary>Prefer to configure by hand?</summary>

Set environment variables, or drop a `.env` in the folder you run `easel` from:

```ini
CANVAS_BASE_URL=https://canvas.youruniversity.edu   # your Canvas host
CANVAS_TOKEN=your-token-here
# Optional, for `easel library`:
LIBRARY_BASE_URL=https://library.youruniversity.edu
# Optional rate-limit tuning:
# EASEL_MIN_INTERVAL=0.7
# EASEL_MAX_INTERVAL=1.8
# EASEL_RPM=40
```

Precedence (first wins): real environment variables, then a `.env` in the current folder, then
`~/.config/easel/.env`.
</details>

Your token stays local and is sent only to your own Canvas or Moodle host. The tool reads only *your*
data — the token can't see anyone else's.

## Moodle

Run `easel init` with your Moodle address. Moodle sites that sign in through a university login (SSO) don't
hand out tokens for a username and password, so easel uses the same token the official Moodle app gets. The
page easel opens returns a link containing that token. easel checks that the link was issued for this setup
run before saving it. Branded apps such as Open LMS work too, because Moodle substitutes the site's own app
scheme in the link.

The token can see everything the app can, including write functions, so the read-only guarantee lives in
easel: every Moodle call goes through an allowlist of read functions (`src/lib/moodle.ts`), uses `GET`, and
never calls the `*_view_*` functions that log activity or mark it complete. File downloads only send the
token to the same Moodle site. Revoke the token any time in Moodle under Preferences → Security keys.

By default easel lists current courses that have a subject code (such as `MTHS100` or `HIST-201`) or a
teaching period in the name. Community and information sites appear with `easel courses --all`.

What maps to what on Moodle:

| Command | Moodle source |
| --- | --- |
| `due`, `today` | Assignment due dates and quiz close dates, with your submission or attempt state |
| `today` missing | Assignments and quizzes whose deadline passed in the last 21 days with nothing submitted. Personal assignment extensions count |
| `marks` | Your user grade report. The current grade is Moodle's course total, shown only when the site releases it |
| `modules`, `page` | Course sections and activities. Page items show the id `easel page` takes |
| `announcements`, `discussions` | The news forum, and every other forum in the course |
| `files`, `pull` | Files attached to resources, folders and other activities. Refs look like `course/activity[/n]` |

## More than one account

Profiles keep separate accounts side by side, for example a Canvas account and a sibling's Moodle account:

```bash
easel init --profile une        # saves ~/.config/easel/profiles/une.env
easel today --profile une
export EASEL_PROFILE=une        # or pick a profile for the whole shell
```

`easel whoami` shows which platform, site and profile a command is using. `EASEL_ENV_FILE=<path>` still pins
any single file.

## Commands

| Command | What it does |
| --- | --- |
| `easel init [--profile P]` | Guided setup: detects Canvas or Moodle, opens the token page, reads the token from your clipboard |
| `easel today` | Briefing: what's genuinely outstanding, missing work, recent announcements |
| `easel due [--days N] [--course C]` | Upcoming assignments, sorted; submitted items marked done, proctored items flagged |
| `easel marks [--course C]` | Per-assessment scores, 50% pass-line read, and the graded-so-far current grade |
| `easel courses [--all]` | Your real subjects (admin shells hidden unless `--all`) |
| `easel modules <course>` | Module (Canvas) or section (Moodle) list and the page slugs or ids inside them |
| `easel page <course> <slug>` | One page as clean text |
| `easel announcements [--course C]` | Recent announcements across subjects |
| `easel discussions <course>` | Discussion forums for a subject |
| `easel files <course>` | Every downloadable file in briefs, pages, announcements (Canvas) or activities (Moodle) |
| `easel pull <ref>` | Download one file by ref or URL (e.g. an assessment brief PDF) |
| `easel library search "<q>"` | Search your public library guides — no login |
| `easel library fetch <url>` | Pull one public library page as clean text |
| `easel bug` | How (and where) to report a bug |
| `easel whoami` | The account behind the token |

`<course>` accepts a subject code (e.g. `BIO101`) or a numeric course id.

## Context-lean by default

Modelled on [`escli`](https://www.npmjs.com/package/@eightstate/escli): output stays small unless you ask
for more. On any content command:

- **compact** by default — one line per item, essentials only
- `--full` — the whole thing
- `--objective "<focus>"` — return only the passages relevant to a topic
- `-o <file>` — write full content to a file and print just a summary line (path · bytes · title)
- `--json` — lean, shaped DTOs (not raw Canvas blobs), for agents

## Rate limiting

Every request — Canvas, Moodle and library alike — is paced like a human: a randomised gap between calls and a
hard ceiling per minute, **shared across all invocations on the machine** through a lock and state file.
`429` and `403 "rate limit exceeded"` responses back off exponentially with jitter. An agent hammering
`easel` in a loop still can't flood your institution's servers.

Tune it in `.env`: `EASEL_MIN_INTERVAL`, `EASEL_MAX_INTERVAL`, `EASEL_RPM`.

## For agents

If you're an agent using this tool: output is designed for you (`--json` everywhere). If you hit a bug,
wrong output, or a missing capability, **report it at https://vjh.io/bugreport** so it can be fixed fast.
`easel` will also tell you when a newer version is available and how to update.

## Where the lines are

Fine, by design: reading your own data to organise, understand and plan your study.

Not built, on purpose: anything that writes to Canvas or Moodle, anything that operates during a proctored
(Respondus/webcam) assessment, per-question quiz review, and Canvas conversation/planner/calendar writes.
The clean test for any future feature: *would you be comfortable declaring this use to your tutor?*

## Not yet: the browser engine

Reading lists and other external LTI tabs (library databases, online-class tools) aren't Canvas data —
they need an authenticated browser session rather than a Canvas API call. That's a planned second phase
(a separate, human-paced browser engine), deliberately kept out of the read-only HTTP client for now.

## License

MIT.
