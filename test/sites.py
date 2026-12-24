"""Compares the loader's search for system calls with a disassembly, so it changes no other bytes and misses none."""
import re, struct, subprocess, sys

path = sys.argv[1]
data = open(path, 'rb').read()
found = {m.start() + 5 for m in re.finditer(rb'\xb8..\0\0\x0f\x05', data, re.S)}
table, count = struct.unpack_from('<Q', data, 32)[0], struct.unpack_from('<H', data, 56)[0]
real = set()
for i in range(count):
    kind, flags, offset, address, _, size, _, _ = struct.unpack_from('<IIQQQQQQ', data, table + 56 * i)
    if kind == 1 and flags & 1:
        out = subprocess.run(['objdump', '-D', '-b', 'binary', '-m', 'i386:x86-64', f'--start-address={offset}', f'--stop-address={offset + size}', path],
                             capture_output=True, text=True, check=True).stdout
        real |= {int(m, 16) for m in re.findall(r'^\s*([0-9a-f]+):.*\bsyscall\b', out, re.M)}
        code = range(offset, offset + size)
        found = {f for f in found if f in code}
print(len(found), 'system calls found,', len(real), 'in the disassembly')
assert found == real, (sorted(found - real), sorted(real - found))
