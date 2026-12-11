// ats-url.js — turn a posting link into its hiring system, board and direct apply URL.
// Pure. Used to resolve startup-board / VC-board / Built In links to the company's own application form.
//   parse(url) → { ats, board, id, url, applyUrl } or null (a system Autopilot has no board API for)
//   spec(parsed) → 'greenhouse:stripe', the board spec finder.fetchBoard reads

const GH = /^(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io$/;

function parse(link) {
  let u;
  try { u = new URL(String(link)); } catch (_) { return null; }
  const host = u.hostname.replace(/^www\./, ''), seg = u.pathname.split('/').filter(Boolean);
  if (GH.test(host) && seg[0] === 'embed') {
    const board = u.searchParams.get('for'), id = u.searchParams.get('token');
    return board && id ? gh(board, id) : null;
  }
  if (GH.test(host) && seg[0]) {
    const id = seg[1] === 'jobs' ? seg[2] : u.searchParams.get('gh_jid');
    return id ? gh(seg[0], id) : null;
  }
  if (host === 'jobs.ashbyhq.com' && seg[0] && /^[0-9a-f-]{20,}$/i.test(seg[1] || '')) {
    const url = `https://jobs.ashbyhq.com/${seg[0]}/${seg[1]}`;
    return { ats: 'ashby', board: seg[0], id: seg[1], url, applyUrl: url + '/application' };
  }
  if (host === 'jobs.lever.co' && seg[0] && seg[1]) {
    const url = `https://jobs.lever.co/${seg[0]}/${seg[1]}`;
    return { ats: 'lever', board: seg[0], id: seg[1], url, applyUrl: url + '/apply' };
  }
  if (host === 'apply.workable.com' && seg[0] && seg[1] === 'j' && seg[2]) {
    const url = `https://apply.workable.com/${seg[0]}/j/${seg[2]}/`;
    return { ats: 'workable', board: seg[0], id: seg[2], url, applyUrl: url + 'apply/' };
  }
  if (host === 'jobs.smartrecruiters.com' && seg[0] && seg[1]) {
    const id = seg[1].split('-')[0];
    return { ats: 'smartrecruiters', board: seg[0], id, url: `https://jobs.smartrecruiters.com/${seg[0]}/${id}`,
      applyUrl: `https://jobs.smartrecruiters.com/oneclick-ui/company/${seg[0]}/publication/${id}` };
  }
  return null;
}

function gh(board, id) {
  return { ats: 'greenhouse', board, id, url: `https://boards.greenhouse.io/${board}/jobs/${id}`, applyUrl: `https://job-boards.greenhouse.io/embed/job_app?for=${board}&token=${id}` };
}

const spec = (p) => (p ? `${p.ats}:${p.board}` : '');

module.exports = { parse, spec };
