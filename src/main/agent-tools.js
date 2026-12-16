// agent-tools.js — the MCP tool list and server instructions of agent.js (names, descriptions, input schemas).

const INSTRUCTIONS = 'JobBrowser is the person\'s own browser for job applications. Read pages as text: snapshot lists every '
  + 'button, link and field with a ref (e12, or f3e12 inside an embedded frame); act with click/type/select_option/set_checked/'
  + 'upload_file using that ref, then snapshot again. Refs change after a page changes. JobBrowser will not type passwords: '
  + 'the person signs in. Before pressing a final Submit/Apply button, confirm with the person in chat. autofill runs the '
  + 'built-in application filler, which fills page by page and stops before submitting. Tab 0 is the side panel (Fill, Tailor, '
  + 'Compile & Download …): snapshot and click it like a page; it acts on the active job tab.';

const tabArg = { tab: { type: 'integer', description: 'Tab id from list_tabs (default: the active job tab; 0 is the side panel)' } };
const refArg = { ref: { type: 'string', description: 'Element ref from snapshot, e.g. e12 or f3e12' } };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const TOOLS = [
  { name: 'list_tabs', description: 'List the open job tabs (id, title, URL; * marks the active one).', inputSchema: obj({}) },
  { name: 'open_tab', description: 'Open a URL (or search words) in a new job tab and wait for it to load.', inputSchema: obj({ url: { type: 'string' } }, ['url']) },
  { name: 'switch_tab', description: 'Make a job tab the active one.', inputSchema: obj(tabArg, ['tab']) },
  { name: 'close_tab', description: 'Close a job tab.', inputSchema: obj(tabArg, ['tab']) },
  { name: 'navigate', description: 'Go to a URL (or search words) in a tab, or "back", "forward", "reload". Waits for the page to load.', inputSchema: obj({ url: { type: 'string' }, ...tabArg }, ['url']) },
  { name: 'snapshot', description: 'The page as text: every button, link and field in every frame, each with a ref, their values and states, plus the start of the page text.',
    inputSchema: obj({ ...tabArg, text_limit: { type: 'integer', description: 'Characters of page text to include (default 3000, 0 for none)' }, find: { type: 'string', description: 'Only list elements whose label contains this' } }) },
  { name: 'page_text', description: 'The page\'s visible text, in pages (for long job descriptions).', inputSchema: obj({ ...tabArg, offset: { type: 'integer' }, limit: { type: 'integer' } }) },
  { name: 'click', description: 'Click an element with a real mouse click (or a script click when something covers it).', inputSchema: obj({ ...refArg, ...tabArg }, ['ref']) },
  { name: 'type', description: 'Type text into a field. Replaces what is there unless append is true; enter presses Enter after.',
    inputSchema: obj({ ...refArg, text: { type: 'string' }, append: { type: 'boolean' }, enter: { type: 'boolean' }, ...tabArg }, ['ref', 'text']) },
  { name: 'select_option', description: 'Choose an option in a <select> dropdown by its text or value. Custom dropdowns: click them, snapshot, click the option.',
    inputSchema: obj({ ...refArg, option: { type: 'string' }, ...tabArg }, ['ref', 'option']) },
  { name: 'set_checked', description: 'Tick or untick a checkbox, radio button or switch.', inputSchema: obj({ ...refArg, checked: { type: 'boolean' }, ...tabArg }, ['ref', 'checked']) },
  { name: 'press_key', description: 'Press a key in the focused element: Enter, Tab, Escape, Backspace, Delete, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, Space.',
    inputSchema: obj({ key: { type: 'string' }, ...tabArg }, ['key']) },
  { name: 'scroll', description: 'Scroll the page up or down by screens, or bring an element into view.',
    inputSchema: obj({ direction: { type: 'string', enum: ['up', 'down'] }, screens: { type: 'number' }, ...refArg, ...tabArg }) },
  { name: 'upload_file', description: 'Attach a file to a file upload field: resume: true for the resume saved in JobBrowser Settings, or path for a document in the home folder.',
    inputSchema: obj({ ...refArg, resume: { type: 'boolean' }, path: { type: 'string' }, ...tabArg }, ['ref']) },
  { name: 'wait_for', description: 'Wait until text appears on the page (up to 30 s), or just wait some seconds.', inputSchema: obj({ text: { type: 'string' }, seconds: { type: 'number' }, ...tabArg }) },
  { name: 'screenshot', description: 'A picture of the tab, only for layout questions text cannot answer.', inputSchema: obj(tabArg) },
  { name: 'read_profile', description: 'The person\'s saved application profile (name, contact, work authorization, answers…), secrets left out.', inputSchema: obj({}) },
  { name: 'autofill', description: 'JobBrowser\'s own Apply filler on a tab: start (fills page by page, never submits), status, continue, pause, resume, stop, undo.',
    inputSchema: obj({ action: { type: 'string', enum: ['start', 'status', 'continue', 'pause', 'resume', 'stop', 'undo'] }, ...tabArg,
      resume_path: { type: 'string', description: 'start only: a PDF in the home folder (or JobBrowser\'s own uploads folder) to upload as the resume for this run instead of the saved one' },
      cover_letter: { type: 'boolean', description: 'start only: write and upload a cover letter PDF when the form requires one (default true)' } }, ['action']) },
  { name: 'find_application', description: 'Search past job applications (company, title, location, date, ATS, notes; newest first) and get the resume PDF path, job posting URL and saved job description for each. Empty query lists the latest. include_jd returns the full job description text of the first match.',
    inputSchema: obj({ query: { type: 'string' }, include_jd: { type: 'boolean', description: 'also return the cleaned-up job description text of the top match' } }) },
  { name: 'autopilot', description: 'Autopilot (the one-click job applier): status; find_and_apply (find new jobs on the switched-on sites and fill them, submitting the ready ones when auto-submit is on); submit_ready; stop; settings (show); set (save settings from `settings`).',
    inputSchema: obj({ action: { type: 'string', enum: ['status', 'find_and_apply', 'submit_ready', 'stop', 'settings', 'set'] }, settings: { type: 'object' } }, ['action']) }
];

module.exports = { INSTRUCTIONS, TOOLS };
