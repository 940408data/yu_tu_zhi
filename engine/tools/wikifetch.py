"""Fetch the wikisource pages behind maps/<id>/history.txt and collect the heading
anchors the viewer's source links need.

  py engine/tools/wikifetch.py --map=shandong-1            # plain text of every volume -> dist/_scratch/wiki-*.txt
  py engine/tools/wikifetch.py --map=shandong-1 --anchors  # also record historySource.anchors in maps/<id>/meta.json

Wikimedia is unreachable directly from here, so pages go through the local proxy
client (default http://127.0.0.1:7890; --proxy= for another address, --proxy=""
to connect directly). A zh-hans page keeps the heading ids of the original
(traditional) text, dot-separated UTF-8 hex -- 濟南府 -> .E6.BF.9F.E5.8D.97.E5.BA.9C --
so app.js needs the traditional spelling of every section named in history.txt;
it is written to meta.historySource.anchors as {volume: {section: heading}}.
Sections the page has no heading for (归德府 is only a paragraph under 河南) keep
whatever hand-written anchor meta.json already holds.
"""
import argparse, html, json, re, sys, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRATCH = ROOT / 'dist' / '_scratch'
DEFAULT_PROXY = 'http://127.0.0.1:7890'


def say(text):
    # the Windows console is GBK; keep output readable regardless
    print(str(text).encode('unicode_escape').decode())


def fetch(title, proxy):
    handlers = [urllib.request.ProxyHandler({'http': proxy, 'https': proxy})] if proxy else [urllib.request.ProxyHandler({})]
    opener = urllib.request.build_opener(*handlers)
    opener.addheaders = [('User-Agent', 'Mozilla/5.0 (yu_tu_zhi source fetch)')]
    with opener.open('https://zh.wikisource.org/zh-hans/' + urllib.parse.quote(title), timeout=90) as response:
        return response.read().decode('utf-8')


def plain_text(page):
    m = re.search(r'<div class="mw-parser-output">(.*?)<div class="printfooter"', page, re.S)
    body = m.group(1) if m else page
    body = re.sub(r'<(script|style)[^>]*>.*?</\1>', '', body, flags=re.S)
    body = re.sub(r'</(p|div|li|h[1-6]|tr|dd|dt)>', '\n', body)
    body = re.sub(r'<br\s*/?>', '\n', body)
    text = html.unescape(re.sub(r'<[^>]+>', '', body))
    text = re.sub(r'[ \t　]+', ' ', text)
    return re.sub(r'\n\s*\n+', '\n', text).strip() + '\n'


def headings(page):
    """{heading as displayed (simplified): its id attribute}"""
    found = {}
    for m in re.finditer(r'<h([1-6])\b([^>]*)>(.*?)</h\1>', page, re.S):
        id_match = re.search(r'\bid="([^"]+)"', m.group(2)) or re.search(r'<span[^>]*\bid="([^"]+)"', m.group(3))
        if not id_match:
            continue
        text = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', m.group(3)))).strip()
        found.setdefault(text, id_match.group(1))
    return found


def heading_text(anchor):
    """undo MediaWiki's legacy id encoding (.E6.BF.9F... -> 濟南府)"""
    if re.fullmatch(r'(\.[0-9A-F]{2})+', anchor):
        try:
            return bytes.fromhex(anchor.replace('.', '')).decode('utf-8')
        except UnicodeDecodeError:
            pass
    return anchor


def used_sections(history_path):
    """{volume: set(section)} for every history.txt line"""
    sections = {}
    for line in history_path.read_text('utf-8').splitlines():
        if not line or line.startswith('#'):
            continue
        _, volume, section, *_ = line.split('|')
        sections.setdefault(volume, set()).add(section)
    return sections


def write_anchors(meta_path, anchors):
    """replace the anchors block inside historySource, keeping the file's hand formatting"""
    lines = meta_path.read_text('utf-8').split('\n')
    start = next(i for i, line in enumerate(lines) if line.startswith('  "historySource": {'))
    end = next(i for i in range(start + 1, len(lines)) if lines[i] == '  },')
    body = lines[start + 1:end]
    while True:  # drop the previous block, from its opening line to the matching "    },"
        first = next((i for i, line in enumerate(body) if line.startswith('    "anchors": {')), None)
        if first is None:
            break
        last = next(i for i in range(first, len(body)) if body[i] == '    }')
        del body[first:last + 1]
    block = ['    "anchors": {']
    volumes = ['      "%s": { %s }' % (volume, ', '.join('"%s": "%s"' % pair for pair in found.items()))
               for volume, found in anchors.items() if found]  # one line per volume, like the other inline objects
    block += [line + (',' if i < len(volumes) - 1 else '') for i, line in enumerate(volumes)]
    block.append('    }')  # last key of historySource, so no trailing comma
    body[-1] = body[-1].rstrip(',') + ','  # the key before the block (validVolumes) now needs a comma too
    body.extend(block)
    lines[start + 1:end] = body
    meta_path.write_text('\n'.join(lines), 'utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--map', required=True, help='map id under maps/')
    parser.add_argument('--anchors', action='store_true', help='write historySource.anchors into the map\'s meta.json')
    parser.add_argument('--proxy', default=DEFAULT_PROXY, help='proxy for wikisource access (default %(default)s; "" = direct)')
    args = parser.parse_args()
    map_dir = ROOT / 'maps' / args.map
    meta = json.loads((map_dir / 'meta.json').read_text('utf-8'))
    # 明史/卷{volume} is the page title in https://zh.wikisource.org/zh-hans/明史/卷{volume}#{section}
    path = urllib.parse.unquote(urllib.parse.urlsplit(meta['historySource']['urlTemplate']).path)
    parts = path.lstrip('/').split('/', 1)
    prefix = parts[1] if parts[0] in ('wiki', 'zh-hans', 'zh-hant') else path.lstrip('/')
    prefix = prefix.split('{volume}')[0]
    sections = used_sections(map_dir / 'history.txt')
    kept = meta['historySource'].get('anchors', {})  # hand-written anchors for headings the page lacks
    SCRATCH.mkdir(parents=True, exist_ok=True)
    anchors = {}
    for volume in sorted(sections, key=int):
        page = fetch(prefix + volume, args.proxy)
        out = SCRATCH / ('wiki-' + (prefix + volume).replace('/', '_') + '.txt')
        out.write_text(plain_text(page), 'utf-8')
        say('%s: %d lines' % (out.name, len(out.read_text('utf-8').splitlines())))
        ids = headings(page)
        anchors[volume] = {}
        for section in sorted(sections[volume]):
            anchor = ids.get(section)
            if anchor is None:
                if section in kept.get(volume, {}):  # e.g. 归德府 is only a paragraph under 河南
                    anchors[volume][section] = kept[volume][section]
                    say('  卷%s %s -> %s (kept from meta.json: no heading on the page)' % (volume, section, kept[volume][section]))
                else:
                    say('  no heading for 卷%s %s -- point it at a heading in historySource.anchors' % (volume, section))
                continue
            traditional = heading_text(anchor)
            if traditional != section:
                anchors[volume][section] = traditional
            say('  卷%s %s -> %s%s' % (volume, section, traditional, '' if traditional == section else ' *'))
    if args.anchors:
        write_anchors(map_dir / 'meta.json', anchors)
        say('anchors written to maps/%s/meta.json (%d headings differ from the simplified section names)' % (args.map, sum(map(len, anchors.values()))))


if __name__ == '__main__':
    sys.exit(main())
