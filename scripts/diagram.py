#!/usr/bin/env python3
# scripts/diagram.py — draws docs/how-it-works-{light,dark}.svg (README diagram). Run: python3 scripts/diagram.py
import os

THEMES = {
    'light': dict(bg='#ffffff', ink='#1f2328', muted='#59636e', line='#d1d9e0', panel='#f6f8fa', box='#ffffff', accent='#0969da', accentSoft='#ddf4ff', badge='#1f2328', badgeInk='#ffffff'),
    'dark':  dict(bg='#0d1117', ink='#e6edf3', muted='#9198a1', line='#3d444d', panel='#151b23', box='#0d1117', accent='#4493f8', accentSoft='#0d2847', badge='#e6edf3', badgeInk='#0d1117'),
}
W, H = 980, 560
FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"

def svg(t):
    c = THEMES[t]
    out = []
    a = out.append
    def box(x, y, w, h, title, sub='', accent=False, fill=None):
        stroke = c['accent'] if accent else c['line']
        a(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{fill or (c["accentSoft"] if accent else c["box"])}" stroke="{stroke}" stroke-width="{1.5 if accent else 1}"/>')
        ty = y + h / 2 + (-4 if sub else 5)
        a(f'<text x="{x + 16}" y="{ty}" font-size="14" font-weight="600" fill="{c["ink"]}">{title}</text>')
        if sub: a(f'<text x="{x + 16}" y="{ty + 18}" font-size="12" fill="{c["muted"]}">{sub}</text>')
    def arrow(pts, label='', n=None, lx=None, ly=None, accent=False, both=False, anchor='middle'):
        col = c['accent'] if accent else c['ink']
        mid = 'arrowA' if accent else 'arrow'
        if pts:
            d = 'M' + ' L'.join(f'{x},{y}' for x, y in pts)
            start = f' marker-start="url(#{mid})"' if both else ''
            a(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="1.5" marker-end="url(#{mid})"{start}/>')
        if label:
            tx = lx if lx is not None else (pts[0][0] + pts[-1][0]) / 2
            ty = ly if ly is not None else pts[0][1] - 10
            if n is not None:
                w = len(label) * 6.6 + 26
                bx = tx - w / 2 if anchor == 'middle' else tx
                a(f'<rect x="{bx - 4}" y="{ty - 13}" width="{w + 8}" height="20" rx="10" fill="{c["bg"]}"/>')
                a(f'<circle cx="{bx + 8}" cy="{ty - 3}" r="8" fill="{c["accent"] if accent else c["badge"]}"/>')
                a(f'<text x="{bx + 8}" y="{ty + 1}" text-anchor="middle" font-size="11" font-weight="700" fill="{c["badgeInk"]}">{n}</text>')
                a(f'<text x="{bx + 22}" y="{ty + 1}" font-size="12.5" fill="{c["ink"]}">{label}</text>')
            else:
                a(f'<text x="{tx}" y="{ty}" text-anchor="{anchor}" font-size="12" fill="{c["accent"] if accent else c["muted"]}">{label}</text>')

    a(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="{FONT}" role="img" '
      'aria-label="How JobBrowser applies to a job: Autopilot lists open jobs from company job boards; the form filler asks your own signed-in Claude Code for answers, which uses your Claude plan instead of an API key; the job tab fills and submits the employer form; security codes are read from Gmail; your profile, resume and history stay encrypted on your computer.">')
    a(f'<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{c["ink"]}"/></marker>'
      f'<marker id="arrowA" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{c["accent"]}"/></marker></defs>')
    a(f'<rect width="{W}" height="{H}" fill="{c["bg"]}"/>')

    # Zones
    a(f'<rect x="20" y="40" width="600" height="500" rx="12" fill="none" stroke="{c["line"]}" stroke-dasharray="5 5"/>')
    a(f'<text x="40" y="30" font-size="12" font-weight="600" letter-spacing="0.08em" fill="{c["muted"]}">YOUR COMPUTER</text>')
    a(f'<text x="700" y="30" font-size="12" font-weight="600" letter-spacing="0.08em" fill="{c["muted"]}">INTERNET</text>')

    # JobBrowser
    a(f'<rect x="40" y="70" width="320" height="330" rx="10" fill="{c["panel"]}" stroke="{c["line"]}"/>')
    a(f'<text x="60" y="98" font-size="15" font-weight="700" fill="{c["ink"]}">JobBrowser</text>')
    a(f'<text x="160" y="98" font-size="12" fill="{c["muted"]}">desktop app</text>')
    box(60, 120, 280, 60, 'Autopilot', 'finds, queues and submits jobs')
    box(60, 210, 280, 60, 'Form filler', 'answers every question', accent=True)
    box(60, 300, 280, 60, 'Job tab', 'the employer’s real form')
    # Local store
    box(40, 450, 320, 60, 'Encrypted storage', 'profile · résumé · answers · history')
    arrow([(200, 400), (200, 446)], 'reads / saves', lx=212, ly=428, anchor='start', both=True)
    # Claude Code
    box(420, 210, 180, 60, 'Claude Code', 'signed in, no API key', accent=True)

    # External
    box(700, 120, 260, 60, 'Company job boards', 'Greenhouse · Ashby · Lever …')
    box(700, 210, 260, 60, 'Anthropic', 'your Claude Pro / Max plan', accent=True)
    box(700, 300, 260, 60, 'Employer application form', 'hosted by the job board')
    box(700, 390, 260, 60, 'Gmail', 'read-only')

    # Flows
    arrow([(342, 150), (696, 150)], 'List open jobs that fit', n=1, ly=140)
    arrow([(342, 240), (416, 240)], '', accent=True, both=True)
    arrow([(602, 240), (696, 240)], 'your plan', lx=649, ly=230, accent=True, both=True)
    arrow([], 'Your own Claude writes the answers', n=2, lx=510, ly=198, accent=True)
    arrow([(342, 330), (696, 330)], 'Fill, then submit', n=3, ly=320, both=True)
    arrow([(696, 420), (380, 420), (380, 350), (344, 350)], 'Security code, confirmation', n=4, lx=540, ly=410)

    a('</svg>')
    return '\n'.join(out)

root = os.path.join(os.path.dirname(__file__), '..', 'docs')
os.makedirs(root, exist_ok=True)
for t in THEMES:
    with open(os.path.join(root, f'how-it-works-{t}.svg'), 'w') as f: f.write(svg(t) + '\n')
print('wrote docs/how-it-works-light.svg and -dark.svg')
