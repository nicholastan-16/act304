"""Extract ACT 304 question cards + answer sheet from the source PDFs into JSON."""
import json, re, subprocess, sys

def crop(pdf, page, x, w):
    return subprocess.run(['pdftotext', '-f', str(page), '-l', str(page), '-x', str(x), '-y', '0',
                           '-W', str(w), '-H', '842', pdf, '-'], capture_output=True, text=True).stdout

def parse_cards(text):
    # Split on the NUCLEAR header; a card's "No. N" may appear anywhere in its block
    # (or, for the last card on a page, after the page footer).
    blocks = [[]]
    for raw in text.splitlines():
        line = raw.strip()
        if line == 'NUCLEAR': blocks.append([]); continue
        if not line or 'print side' in line or line.startswith(('Nuclear Basics', 'Nuclear Incidents')) or re.match(r'^(ronts|fronts)', line):
            continue
        blocks[-1].append(line)
    cards = []
    for b in blocks:
        nos = [l for l in b if re.match(r'^No\. \d+$', l)]
        body = [l for l in b if l not in nos]
        if not body:
            if nos and cards and cards[-1]['no'] is None: cards[-1]['no'] = int(nos[0][4:])
            continue
        cur = {'no': int(nos[0][4:]) if nos else None, 'q': '', 'options': []}
        for line in body:
            m = re.match(r'^([ABCD]) (.+)$', line)
            if m and len(cur['options']) == 'ABCD'.index(m.group(1)):
                cur['options'].append(m.group(2))
            elif cur['options']: cur['options'][-1] += ' ' + line
            else: cur['q'] = (cur['q'] + ' ' + line).strip()
        cards.append(cur)
    for c in cards:
        if c['no'] is None:
            # trailing number for the final card can sit after the footer in the same crop
            nums = [int(n) for n in re.findall(r'No\. (\d+)', text)]
            have = {x['no'] for x in cards if x['no']}
            c['no'] = next(n for n in nums if n not in have)
    return cards

def parse_answers(pdf):
    text = subprocess.run(['pdftotext', '-layout', pdf, '-'], capture_output=True, text=True).stdout
    sections = {'general': {}, 'incident': {}}
    sec = 'general'; cur = None
    for line in text.splitlines():
        if 'NUCLEAR INCIDENTS' in line: sec = 'incident'; cur = None; continue
        m = re.match(r'^\s*(\d+)\s+([ABCD])\s+(.*)$', line)
        if m and not line.startswith('     ANSWER'):
            cur = {'answer': m.group(2), 'explain': m.group(3).strip()}
            sections[sec][int(m.group(1))] = cur; continue
        if cur and line.strip() and 'ANSWER' not in line:
            cur['explain'] += ' ' + line.strip()
    return sections

qpdf, apdf = sys.argv[1], sys.argv[2]
decks = {'general': [], 'incident': []}
for deck, pages in (('general', (1, 3, 5)), ('incident', (7, 9, 11))):
    for pi, p in enumerate(pages):
        for col, x in enumerate((0, 297)):
            cs = parse_cards(crop(qpdf, p, x, 298))
            assert len(cs) == 5, (deck, p, x, len(cs))
            for k, c in enumerate(cs):   # left column = odd numbers, right = even, 10 per page
                c['no'] = pi * 10 + 2 * k + 1 + col
            decks[deck] += cs
ans = parse_answers(apdf)
out = {}
for deck in decks:
    lst = sorted(decks[deck], key=lambda c: c['no'])
    assert [c['no'] for c in lst] == list(range(1, 31)), (deck, [c['no'] for c in lst])
    for c in lst:
        assert len(c['options']) == 4, c
        a = ans[deck][c['no']]
        c['answer'] = 'ABCD'.index(a['answer'])
        c['explain'] = re.sub(r'\s+', ' ', a['explain']).replace(' —', ' —')
    out[deck] = lst
json.dump(out, sys.stdout, ensure_ascii=False, indent=1)
