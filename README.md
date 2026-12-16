# JobBrowser

A desktop browser for job applications. It fills applications with your profile, signs in to careers sites for you, finds new jobs on company hiring sites, and can be driven by **Claude Code** so Claude applies for you while you watch.

- **Fill**: the side panel fills any application page with your saved profile, resume and answers.
- **Apply**: fills a multi-page application page by page and stops before Submit.
- **Job Site Accounts**: signs in to, or creates, careers-site accounts with one email and a default password you choose.
- **Autopilot** (`Cmd+Shift+A`): one click finds IT/support jobs on Greenhouse, Ashby, Lever, Workable and SmartRecruiters (Indeed and LinkedIn optional), fills them and submits the ones with nothing left to answer.
- **Claude Code control**: Claude reads pages as text and drives the tabs through a local, key-protected connection on your Mac.
- **No API key**: the filler's AI can be your own Claude Code (Pro/Max plan) instead of a paid API.

Your data stays on your computer, encrypted (macOS Keychain / Windows DPAPI). Nothing personal ships with the app.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/how-it-works-dark.svg">
  <img alt="How JobBrowser applies to a job: Autopilot lists open jobs from company job boards; the form filler asks your own signed-in Claude Code for answers, using your Claude plan instead of an API key; the job tab fills and submits the employer's form; security codes come from Gmail; your data stays encrypted on your computer." src="docs/how-it-works-light.svg" width="100%">
</picture>

1. **Find**: Autopilot reads the public job boards of companies (Greenhouse, Ashby, Lever …) and keeps only jobs that match your pay, location and role.
2. **Answer**: the form filler asks *your* Claude Code, signed in with your Claude Pro/Max plan, so there's no API key and no extra cost.
3. **Fill and submit**: JobBrowser types the answers into the employer's real form and presses Submit.
4. **Confirm**: if the site emails a security code, it's read from your Gmail (read-only); every application is recorded so none is sent twice.

Everything except the job sites, Anthropic and Gmail runs on your computer, and your profile, résumé and history are stored there encrypted.

---

## Setup for a new user

### 1. What you need
- A Mac with Apple silicon (M1 or newer) or a Windows 10/11 PC.
- A Claude **Pro or Max** plan. That's the only cost: JobBrowser uses your plan through Claude Code, so you **don't need any API key**.
- (Optional backup) a free AI key, e.g. **Gemini** (<https://aistudio.google.com/apikey>), in case you reach your Claude plan's usage limit.

### 2. Install JobBrowser
Download the latest build from **[Releases](../../releases)**:
- **Mac**: `JobBrowser-mac-arm64.zip`. Unzip it, drag **JobBrowser.app** to Applications, then **right-click → Open** the first time (it isn't notarized). If macOS asks to use the Keychain, choose **Always Allow**.
- **Windows**: `JobBrowser-win32-x64.zip`. Unzip it and run **JobBrowser.exe**. If SmartScreen appears: **More info → Run anyway**.

Or build it yourself: `npm install`, then `npm run dist` (Mac) or `npm run dist:win` (Windows).

### 3. Install and sign in to Claude Code
1. Install Claude Code: <https://claude.com/claude-code>.
2. Open a terminal, type `claude`, and sign in with your Claude Pro/Max account. Type `/exit` when it says you're signed in.

### 4. Fill in your profile (once)
1. Open JobBrowser and click the **side panel → Settings**.
2. Enter your name, email, phone, address, work authorization, education, salary, demographics (optional), and upload your **resume**.
3. Under the AI models, choose **Claude Code (your Claude plan, no key)** for both **Fast** and **Quality**. No key to paste: JobBrowser asks your signed-in Claude Code. (If you ever hit your plan's limit, you can switch to a free Gemini key here.)
4. **Accounts → Job Site Accounts…**: enter your email and a **default password used only for job sites**, then turn it on.
5. **Autopilot (`Cmd+Shift+A`) → Your answers and filters**: current employer and title, minimum pay, cities, remote yes/no, and **Where to apply** (Indeed and LinkedIn are off by default; see the warning below).

Now you can already press **Find & Apply** in Autopilot: JobBrowser finds jobs and fills them using your Claude plan.

### 5. Let Claude drive (optional, the most hands-off way)
1. In JobBrowser: **Claude → Let Claude Code Control Job Tabs**, then **Claude → Copy Claude Code Setup Command**.
2. Paste that command into your terminal once. It looks like
   `claude mcp add --scope user --transport http jobbrowser http://127.0.0.1:47615/mcp --header "Authorization: Bearer …"`.
   The key is private to you; don't share it.
3. Optional, in **claude.ai → Settings → Connectors**: connect **Gmail** (Claude can read Greenhouse security codes and check confirmation emails) and **Indeed** (job search without Indeed's robot checks). Restart Claude Code afterwards.

### 6. Start Claude
Open a terminal in this folder, run `claude`, and paste this first message (edit the brackets):

```
Help me apply for jobs using JobBrowser (this repo), not Chrome. It is open with Claude control on
(the `jobbrowser` MCP server).

About me: I'm looking for [job type, e.g. IT support / help desk] in [area, e.g. Austin TX] or US remote.
Filter: at least [$X/hr], contracts of 12+ months, roles that fit my resume. Skip aggregator / reposting
sites. My standard answers: authorized to work in the US [yes/no], need sponsorship [yes/no], salary
[$X], start [immediately], [demographics or "decline"]. Save these to your memory.

How to work:
- Finish one application completely before the next. If it's stuck, read the site's error
  messages and fix the cause before moving on.
- Write each "Why [company]?" answer yourself for that job.
- Never guess facts you don't know. Ask me. Never solve CAPTCHAs; tell me which tab.
- After each submit, confirm it (Gmail confirmation or the site's Applied list), keep a log of every
  application in your memory, and close the tab.
- Helpers are in scripts/claude/ (see its README). Autopilot is in src/main/autopilot.js.
```

Claude keeps a memory between sessions. To continue another day, start with:
`Continue my job applications. Read your memory first, then [what you want next].`

---

## Good to know
- **CAPTCHAs are yours.** JobBrowser and Claude never solve them; the tab waits for you.
- **Indeed and LinkedIn** don't allow automated applying in their terms and may limit or close your account. Indeed also caps applications per day. Company hiring sites (Greenhouse, Ashby, Lever, Workable, SmartRecruiters) are the safer route.
- **Indeed "Preparing review" that never finishes** is Indeed's robot check refusing the session. Open the job in your normal browser while signed in to Indeed; it resumes the saved draft so you only press Submit.
- **Read what's written for you.** Check "Why us?" answers and anything Autopilot flags before submitting.

## Development
`npm start` runs from source · `npm test` (fast, headless) · `npm run lint` · `npm run verify` (vendor check, lint, tests) · `npm run test:e2e` (opt-in: launches the real app and opens test tabs).
The extension (`vendor/extension`) and fill engine (`vendor/jaf-core`) come from their own repos via `npm run sync`.
