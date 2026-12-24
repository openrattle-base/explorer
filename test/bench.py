"""Times the core alone.   python test/bench.py OUT.json COMMAND..

Each number is the median of 15 requests over a pipe, after one that isn't counted. The plain listing with
os.scandir is there to show how much of the time is the system's own.
"""
import json, os, random, statistics, sys, tempfile, time
from client import Core

out, command = sys.argv[1], sys.argv[2:]
results = []
with tempfile.TemporaryDirectory() as root:
    for n in (100, 1000, 10000, 100000):
        rng, path = random.Random(5), os.path.join(root, str(n))
        os.mkdir(path)
        for i in range(n):
            with open(os.path.join(path, f'{rng.choice(["report", "IMG", "song", "Draft", "data"])} {i}.{rng.choice(["txt", "png", "pdf", "cs", "zip"])}'), 'wb') as f:
                f.write(b'x' * rng.randrange(600))
        core = Core(command)

        def median(action):
            action()
            times = []
            for _ in range(15):
                start = time.perf_counter_ns()
                action()
                times.append((time.perf_counter_ns() - start) / 1e6)
            return round(statistics.median(times), 3)

        def scan():
            with os.scandir(path) as it:
                return sum(1 for _ in it)

        assert core.open(path)[0] == scan() == n
        row = {'files': n, 'system_listing_ms': median(scan), 'open_and_sort_ms': median(lambda: core.open(path)),
               'sort_by_size_ms': median(lambda: core.view(1, True)), 'sort_by_date_ms': median(lambda: core.view(2)), 'sort_by_type_ms': median(lambda: core.view(3)),
               'filter_ms': median(lambda: core.view(0, False, 'img 77'))}
        core.close()
        results.append(row)
        print(row)
json.dump(results, open(out, 'w'), indent=1)
