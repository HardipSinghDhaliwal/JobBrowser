# scripts/claude — Claude Code's job-application helpers

Small Node scripts Claude Code runs to drive JobBrowser through its local MCP server
(JobBrowser → Claude → "Let Claude Code Control Job Tabs", port 47615). They use the same
modules as Autopilot (src/main/answers.js, fixups.js, finder.js, indeed.js, linkedin.js).

| Script | What it does |
|---|---|
| `call.js` | Calls one agent tool. Reads the access key from `~/.claude.json` (never stored here). |
| `batch.js <url>…` | Greenhouse / Ashby / Lever: open, run the filler, fix-ups, show essays, submit when nothing is left. `NOSUBMIT=1` fills only. |
| `fixonly.js <tab>` | Run the fix-ups on an open application. |
| `submit.js <tab>` | Submit an open Greenhouse / Ashby / Lever application (fixes missing Yes/No once). |
| `scan.js` | Scan the company hiring boards for new jobs that fit (no browser). |
| `li_batch.js` | LinkedIn Easy Apply: search, then apply one by one. `Q="a|b" STARTS="0,25" MAX=25`. |
| `in_list.js <url>…` | Indeed Apply for the given job links (find them with the Indeed connector). |
| `in_resume.js <tab>` | Continue an Indeed application already in progress. |
| `in_redo.js <tab> <url>` | Restart an Indeed application from its job page. |
| `site.js <indeed\|linkedin> search\|prepare <url>` | Try a source module without submitting. |

Run from the repo root, e.g. `node scripts/claude/batch.js <url>`. JobBrowser must be open with
Claude control on.
