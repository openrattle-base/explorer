# Rattle Desktop

A small desktop that runs in your browser on programs written in [Rattle](https://github.com/anthropics/rattle). It has a terminal, runs Anthropic's verified ray tracer and zlib, and takes Rattle programs of your own. There is also a native file explorer for Windows. By [openrattle.dev](https://openrattle.dev).

**[Open the desktop](https://openrattle.dev/desktop)** · [Download the file explorer for Windows](https://github.com/openrattle-base/explorer/releases/latest)

[![The Rattle Desktop in a browser, with the terminal and the ray tracer open](docs/desktop.png)](https://openrattle.dev/desktop)

> Rattle is Anthropic's research preview. OpenRattle is an independent community project. It is not affiliated with or endorsed by Anthropic or Microsoft, and it isn't connected with openrattle.org.

## What to try

- Open **Ray tracer** and drag the picture, or move the sun. This is Anthropic's [verified ray tracer](https://github.com/anthropics/rattle/tree/main/rattle/examples/ray_tracer), running on your processor's cores.
- Open **Terminal** and run `compress < poem.txt | decompress`. Both are Anthropic's [verified zlib](https://github.com/anthropics/rattle/tree/main/rattle/examples/zlib), and the shell around them is written in Rattle too.
- Drop a Linux program that Rattle built on the desktop. It is translated in your browser and runs in the terminal, with your keyboard as its input.
- Scroll, sort and filter a folder of 100,000 files.
- Open a folder of your own. Your browser reads its names, sizes and dates, and nothing is sent anywhere.
- Drag a window to an edge or a corner of the screen.
- Type `2^1000 + 1/3` in the calculator. It never rounds.
- Drop a file on the desktop to get its SHA-256.
- In About, press **Check it here**. Your browser translates the programs again and compares the result with what the page is running.

## What is written in Rattle

| Program | What it does |
|---|---|
| [`core/`](core/src) | Reads the raw records of a folder, sorts by name, size, date or type with numbers in their natural order, filters as you type, and searches every folder below. |
| [`desk/`](desk/src) | Where each window is, and what dragging, resizing, snapping, minimizing and the task bar do. The calculator's exact arithmetic, the mine field and SHA-256. |
| [`desk/src/shell.rt`](desk/src/shell.rt) | The terminal's shell: files in memory, pipes, redirects, patterns, name completion and about thirty commands. It works in a Linux terminal too. |
| [`desk/src/mandelbrot.rt`](desk/src/mandelbrot.rt) | A zoom into the Mandelbrot set, in the terminal. |

Three more programs are Anthropic's, from the [examples](https://github.com/anthropics/rattle/tree/3237c1496/rattle/examples) in their repository (Apache-2.0). We built them unchanged: `compress`, `decompress` and the ray tracer's `claim`, which is called `ray` here.

JavaScript draws what these programs answer. In the Windows app, C++ does.

## How a Linux program gets into a browser

Anthropic's Rattle compiles for Linux on x86-64 only. [`browser/`](browser) takes the finished Linux program and translates its machine code to WebAssembly, ahead of time:

1. It finds every function, block and jump table in the ELF file, and reads all its instructions. An instruction it doesn't know is an error, and never a guess.
2. Each machine function becomes one WebAssembly function. Registers become local variables. Jumps become loops and blocks again.
3. The program's system calls become calls to a small loader, which hands it folders, input and memory. Threads take turns on one.

The file core has 40,804 instructions. Translating it takes under half a second in a browser, and the result is 374 KB to download. Integer, AVX, AVX2, FMA and floating-point instructions are covered.

Programs of your own work if they read standard input, use their arguments and print. They can't open files or use the network. You can also run them from Node on any system:

```sh
node browser/run.mjs programs/compress < README.md > readme.z
```

## How it runs on Windows

The same Linux program is inside `RattleExplorer.exe`. A loader ([`host/engine.c`](host/engine.c)) maps it into the app, replaces its 30 system calls with jumps to Windows code, and runs it on a stack of its own. There is no virtual machine, no WSL and no second process. Through the loader, the core can list folders. It can't open, change or delete a file.

The window is plain Win32, with the shell's own right click menu, copy, paste, rename and delete, keyboard control and dark mode.

## What is proved, and what isn't

| | |
|---|---|
| **Proved** by the Rattle compiler | Our four programs are memory safe, from their source to the bytes of the Linux programs. A program that fails the proof doesn't build. |
| **Proved** by Anthropic, and checked by the compiler in our build | That `compress` writes what a short reference decoder turns back into its input, that `decompress` returns what that decoder returns, and that the ray tracer's pictures follow its [specification](https://github.com/anthropics/rattle/tree/main/rattle/examples/ray_tracer#readme) of how light travels. |
| **Tested** | That our programs' answers are right. Lists match a second implementation in Python, hashes match Node's, sums match BigInt. |
| **Tested** | That the translation is right. Linux and WebAssembly gave the same bytes for 117,743 answers of the file core and 252,706 of the desktop's logic, damaged folder listings included. The file core's 40,804 instructions have the same lengths in objdump. |
| **Tested** | 305 vector and floating-point instructions, one by one, in 81,396 cases on a real processor and translated. The results were the same. The one difference that the test allows is in which "not a number" value comes out. |
| **Tested** | That the shell, `compress`, `decompress`, the ray tracer and `mandelbrot` print the same on Linux and translated: 9,955 runs, with 329,856 shell lines and 549 pictures, damaged zlib data included. |
| **Outside the proof** | The translator, the loaders, the system calls they replace, and everything that draws. |

The programs that the desktop and the release use are in [`programs/`](programs), with the hash and the public build of each. [Prove](https://github.com/openrattle-base/explorer/actions/workflows/prove.yml) builds them.

## Next to Windows File Explorer

Measured on Windows Server 2025, on GitHub's runners. Each figure is the median of 7 rounds, and both programs opened the same folder on the same machine.

| Files | Open the folder | Sort by size | Processor time | Memory |
|---:|---:|---:|---:|---:|
| 100 | **95 ms** / 472 ms | **31 ms** / 47 ms | **78 ms** / 578 ms | 21.2 MB / **11.0 MB** |
| 1,000 | **94 ms** / 296 ms | **32 ms** / 59 ms | **78 ms** / 469 ms | 21.2 MB / **9.8 MB** |
| 10,000 | **127 ms** / 410 ms | **31 ms** / 172 ms | **125 ms** / 922 ms | 34.7 MB / **12.9 MB** |
| 100,000 | **187 ms** / 1,311 ms | **32 ms** / 1,326 ms | **203 ms** / 2,297 ms | 45.8 MB / **26.0 MB** |

Rattle Explorer is first in each cell, File Explorer second. Read it with care:

- File Explorer does much more: icons and previews from other programs, columns, network places. This isn't a comparison of languages.
- File Explorer is always running, so its memory and processor time are only what the new window added. Rattle Explorer's are the whole program, and it uses more memory.
- Each folder size ran on a different machine, so compare inside a row. The clock's steps are about 16 ms.
- Most of the opening time isn't the core's. For 100,000 files, Windows took 215 ms to list the folder in a separate test on another machine, and there the core took 70 ms to read and sort the records.

[All the figures](https://github.com/openrattle-base/explorer/actions/runs/51614261926) · [the benchmark](test/bench.ps1)

## Get the Windows app

Download `RattleExplorer.exe` from the [latest release](https://github.com/openrattle-base/explorer/releases/latest). There is nothing to install. You need 64-bit Windows and a processor with AVX2. The file isn't signed, so Windows may warn you about an unknown publisher. You can compare its SHA-256 with the one in the release, or build it yourself.

This is a first version, tested on Windows Server 2025. It has no tabs, thumbnails, or network and phone locations yet.

## Run and build it

The desktop needs only Node. The proved programs are in the repository:

```sh
node desktop/serve.mjs     # then open http://localhost:8080/desktop/
```

Building the Rattle programs needs Linux and the Rattle compiler, and the Windows app needs Visual Studio's C++ tools. [`.github/workflows`](.github/workflows) has the exact steps.

| Folder | |
|---|---|
| `core/`, `desk/` | our Rattle programs |
| `programs/` | those and Anthropic's three, proved and built, with two scenes |
| `browser/` | the translator to WebAssembly, and its loader |
| `desktop/` | the page |
| `host/` | the Windows app |
| `test/` | checks and the benchmark |

## License

Apache-2.0. `programs/compress`, `programs/decompress`, `programs/ray` and the things in `programs/scenes` are Anthropic's, copyright 2026 Anthropic PBC, also Apache-2.0.
