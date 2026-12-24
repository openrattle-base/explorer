"""Checks the core against the system's own answers and a slow, plain copy of its rules.

python test/check.py COMMAND..    (./core on Linux, or rxcli.exe core on Windows)
"""
import os, random, re, struct, sys, tempfile
from client import Core, WINDOWS

core = Core(sys.argv[1:])
FOLDER = 0x10
rng = random.Random(7)


def fold(name):
    return ''.join(c.lower()[0] for c in name)


def key(name):
    out = bytearray()
    for part in re.findall('[0-9]+|[^0-9]', fold(name)):
        if part[0] in '0123456789':
            digits = part.lstrip('0')
            out += b'\x40' + b'\xff' * (len(digits) // 255) + bytes([len(digits) % 255]) + digits.encode()
            continue
        b = part.encode('utf-8', 'surrogatepass' if WINDOWS else 'surrogateescape')
        c = b[0]
        if len(b) == 1 and c < 0x80 and not 97 <= c <= 122:
            c = c + 1 if c < 48 else c - 9 if c <= 64 else c - 35 if c < 97 else 62
            b = bytes([c])
        out += b
    return bytes(out)


def raw(name):
    return name.encode('utf-8', 'surrogatepass' if WINDOWS else 'surrogateescape')


def kind(name):
    at = name.rfind('.')
    return raw(fold(name[at + 1:])) if at > 0 else b''


def expected(rows, column, descending, text):
    rows = [r for r in rows if fold(text) in fold(r[0])]
    rows.sort(key=lambda r: (key(r[0]), raw(r[0])))
    out = []
    for group in ([r for r in rows if r[1] & FOLDER], [r for r in rows if not r[1] & FOLDER]):
        if column == 0:
            group = group[::-1] if descending else group
        else:
            value = {1: lambda r: 0 if r[1] & FOLDER else r[2], 2: lambda r: r[3], 3: lambda r: kind(r[0])}[column]
            # Python keeps equal rows in order, in reverse too.
            group.sort(key=value, reverse=descending)
        out += group
    return [r[0] for r in out]


def system_rows(path):
    out = []
    for it in os.scandir(path):
        about = it.stat(follow_symlinks=False)
        folder = it.is_dir(follow_symlinks=False)
        out.append((it.name, FOLDER if folder else 0, about.st_size, about.st_mtime_ns // 100 + 116444736000000000))
    return out


def check_folder(path, texts=('', 'a', 'E 1', 'zzz-none', 'şı', 'İ')):
    rows = system_rows(path)
    count, folders, size = core.open(path)
    assert (count, folders) == (len(rows), sum(1 for r in rows if r[1])), (path, count, folders, len(rows))
    assert size == sum(r[2] for r in rows if not r[1]), (path, size)
    got = {r[0]: r for r in core.rows()}
    for name, attributes, size, modified in rows:
        a, s, m = got[name][1:]
        assert a & FOLDER == attributes and m == modified and (attributes or s == size), (name, got[name], size, modified)
    for column in range(4):
        for descending in (False, True):
            for text in texts:
                want = expected(rows, column, descending, text)
                assert core.view(column, descending, text) == len(want)
                have = [r[0] for r in core.rows()]
                assert have == want, (path, column, descending, text, [x for x in zip(have, want) if x[0] != x[1]][:3])
    return count


with tempfile.TemporaryDirectory() as root:
    # Names that are hard to sort, to fold or to decode.
    names = ['file 10', 'file 9', 'File 9b', 'FILE 009', 'file', 'file.txt', 'a.TXT', 'b.txt', '.hidden', '..x', 'no ext', 'x.tar.gz',
             'İstanbul.png', 'ISPARTA.png', 'ılık şişe.doc', 'ŞIK.doc', 'çöp', 'Zebra', 'éclair', '日本語.md', '😀 smile.txt', '_under', '-dash', '(1)', '[2]', '~tilde',
             'n' + '1' * 200, 'n' + '2' * 199, 'n0', 'n00', 'n', '100%', '1', '01', "it's", 'a+b', 'a b', 'ab', 'a_b']
    if WINDOWS:
        names += ['half \ud800 pair', '\udc00low']
    else:
        names += ['Same', 'same', 'back\\slash', 'q?*<>|"', 'tab\there', os.fsdecode(b'bad \xff\xfe utf8'), os.fsdecode(b'cut \xe2\x82')]
    hard = os.path.join(root, 'hard ğ')
    os.mkdir(hard)
    for i, name in enumerate(names):
        path = os.path.join(hard, name)
        if i % 5 == 4:
            os.mkdir(path)
        else:
            with open(path, 'wb') as f:
                f.write(b'x' * rng.choice([0, 1, 1, 700, 5000]))
        os.utime(path, (1, 1_600_000_000 + rng.randrange(5) * 1000))
    print('hard names:', check_folder(hard), 'entries')

    empty = os.path.join(root, 'empty')
    os.mkdir(empty)
    assert core.open(empty) == (0, 0, 0) and core.rows() == [] and core.view(1, True, 'a') == 0
    assert core.find(0, 'a') == 0xffffffff

    many = os.path.join(root, 'many')
    os.mkdir(many)
    for i in range(3000):
        with open(os.path.join(many, rng.choice(['img', 'IMG', 'doc ', 'ğ']) + str(rng.randrange(10 ** rng.randrange(1, 6))) + f'-{i}.' + rng.choice(['txt', 'PNG', 'c'])), 'wb') as f:
            f.write(b'y' * rng.randrange(3))
    print('many files:', check_folder(many, ('', 'IMG1', '.png')), 'entries')

    # The next name with a prefix, from a row on and round to the top.
    core.open(hard)
    listed = [r[0] for r in core.rows()]
    for start in (0, 5, len(listed) - 1, 10 ** 6):
        for prefix in ('F', 'a', 'i', 'ş', 'nothing'):
            order = [(start % len(listed) + i) % len(listed) for i in range(len(listed))]
            assert core.find(start, prefix) == next((i for i in order if fold(listed[i]).startswith(fold(prefix))), 0xffffffff)
    assert core.rows(len(listed) + 5, 10) == [] and len(core.rows(len(listed) - 2, 10)) == 2

    # A search of the whole tree, with a deep path beyond Windows's 260 characters.
    deep = root
    for i in range(12):
        deep = os.path.join(deep, f'level {i} ' + 'd' * 30)
        os.mkdir('\\\\?\\' + deep if WINDOWS else deep)
    open(('\\\\?\\' if WINDOWS else '') + os.path.join(deep, 'needle img.txt'), 'w').close()
    base = '\\\\?\\' + root if WINDOWS else root
    for text in ('img', 'needle', 'level', 'none at all', ''):
        want = sorted(os.path.relpath(os.path.join(at, n), base) for at, dirs, files in os.walk(base) for n in dirs + files if fold(text) in fold(n))
        assert core.search(root, text)[0] == len(want)
        assert sorted(r[0] for r in core.rows()) == want, text
    print('search: 5 queries match a walk of the tree')

    # Errors are answers, and the core goes on.
    for path in (os.path.join(root, 'missing'), os.path.join(hard, 'file.txt'), ''):
        try:
            core.open(path)
            raise SystemExit(f'opened {path!r}')
        except OSError as error:
            print('error:', repr(os.path.basename(path)), error)
        assert core.rows() == []
    for request in (b'?', b'V', b'R12', b'N1'):
        try:
            core.call(request)
            raise SystemExit(f'accepted {request!r}')
        except OSError:
            pass

    if not WINDOWS:
        # The Windows records, from a file. Damaged ones must be refused, and never stop the core.
        def block(items):
            out = b''
            for i, (name, attributes, size, modified) in enumerate(items):
                n = name.encode('utf-16-le', 'surrogatepass')
                length = (68 + len(n) + 7) // 8 * 8
                body = struct.pack('<IIqqqqqqIII', 0 if i == len(items) - 1 else length, 0, 1, 2, modified, 4, size, 6, attributes, len(n), 0) + n
                out += body.ljust(length, b'\0')
            return out
        items = [('.', 16, 0, 5), ('..', 16, 0, 5), ('Şema 10.png', 32, 77, 9), ('Şema 9.png', 32, 78, 8), ('Klasör', 16, 0, 7), ('😀\ud800', 32, 1, 1)]
        good, path = block(items), os.path.join(root, 'records')
        open(path, 'wb').write(good)
        assert core.open(path, True) == (4, 1, 156)
        got = core.process and core.call(struct.pack('<cII', b'R', 0, 10))
        assert 'Klasör'.encode() in got and got.index('Şema 9'.encode()) < got.index('Şema 10'.encode()) and '😀'.encode() + b'\xed\xa0\x80' in got
        refused = 0
        for i in range(4000):
            bad = bytearray(good)
            for _ in range(rng.choice([1, 1, 2, 8])):
                bad[rng.choice([rng.randrange(len(bad)), rng.randrange(4), 60 + rng.randrange(4)])] = rng.choice([0, 1, 255, rng.randrange(256)])
            open(path, 'wb').write(bad[:rng.choice([len(bad), rng.randrange(len(bad) + 1)])])
            try:
                core.open(path, True)
                core.view(rng.randrange(4), True, 'a')
                core.call(struct.pack('<cII', b'R', 0, 100))
            except OSError:
                refused += 1
        print(f'damaged records: {refused} of 4000 refused, none stopped the core')

real = [r'C:\Windows\System32', r'C:\Windows', 'C:\\', r'C:\Program Files'] if WINDOWS else ['/usr/bin', '/etc', '/usr/lib', '/']
for path in real:
    rows = [r[0] for r in system_rows(path)]
    core.open(path)
    assert sorted(r[0] for r in core.rows()) == sorted(rows), path
    print('real folder:', path, len(rows))
core.close()
print('all checks passed')
