"""Talks to the core: on Linux to the executable itself, on Windows through rxcli."""
import os, struct, subprocess, time

WINDOWS = os.name == 'nt'


class Core:
    def __init__(self, command):
        self.process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def call(self, request):
        p = self.process
        p.stdin.write(struct.pack('<I', len(request)) + request)
        p.stdin.flush()
        head = p.stdout.read(4)
        assert len(head) == 4, f'the core stopped with {p.wait()} at {request[:60]!r}'
        answer = p.stdout.read(struct.unpack('<I', head)[0])
        if answer[0] == 1:
            raise OSError(answer[1:].decode())
        assert answer[0] == 0
        return answer[1:]

    def timed(self, request):
        start = time.perf_counter_ns()
        answer = self.call(request)
        return answer, (time.perf_counter_ns() - start) / 1e6

    def open(self, path, windows=WINDOWS):
        return struct.unpack('<IIQ', self.call((b'W' if windows else b'L') + os.fsencode(path)))

    def search(self, path, query, windows=WINDOWS):
        return struct.unpack('<IIQ', self.call((b'w' if windows else b'l') + os.fsencode(path) + b'\0' + query.encode()))

    def view(self, column=0, descending=False, text=''):
        return struct.unpack('<I', self.call(bytes([ord('V'), column, descending]) + text.encode()))[0]

    def find(self, start, prefix):
        return struct.unpack('<I', self.call(struct.pack('<cI', b'N', start) + prefix.encode()))[0]

    def rows(self, start=0, count=1 << 30):
        out = []
        while count > 0:
            data = self.call(struct.pack('<cII', b'R', start, min(count, 4096)))
            n, at = struct.unpack_from('<I', data)[0], 4
            for _ in range(n):
                attributes, size, modified, length = struct.unpack_from('<IQQI', data, at)
                at += 24
                out.append((data[at:at + length].decode('utf-8', 'surrogatepass' if WINDOWS else 'surrogateescape'), attributes, size, modified))
                at += length
            assert at == len(data)
            start += n
            count -= n
            if n == 0:
                break
        return out

    def close(self):
        self.process.stdin.close()
        assert self.process.wait(10) == 0
