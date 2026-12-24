# Rattle Explorer

A file explorer for Windows whose core is written in [Rattle](https://github.com/anthropics/rattle).

**[Try it in your browser](https://openrattle.dev/desktop)** · [Download for Windows](https://github.com/openrattle-base/explorer/releases/latest)

[![The Rattle Desktop in a browser, with a folder of 100,000 files open](docs/desktop.png)](https://openrattle.dev/desktop)

The browser demo is a whole small desktop. Its windows are a web page. Its Files app and its search run the same Rattle core as the Windows app, on our server, over sample files.

> Rattle is Anthropic's research preview. OpenRattle is an independent community project. It is not affiliated with or endorsed by Anthropic or Microsoft.

## What the core does

One Rattle program does the work behind the window:

- reads a folder, from the raw records that Windows returns
- sorts by name, size, date or type, with numbers in their natural order (`file 2` before `file 10`)
- filters as you type, ignoring case beyond English letters too
- searches every folder below the one you are in
- finds a name from its first letters

The window around it is plain Win32, with no framework. It has the shell's own right click menu, copy, paste, rename and delete, keyboard control, dark mode, and it follows changes in the folder.

## How Rattle runs on Windows

Rattle builds for Linux only. The core here is a normal Linux program of about 250 KB, and it is inside the `.exe`. A small loader (`host/engine.c`) maps it into the app, replaces its 30 system calls with jumps to Windows code, and runs it on a stack of its own. There is no virtual machine, no WSL and no second process.

The loader answers only a few of those calls. Through it, the core can list folders. It can't open, change or delete a file.

## What is proved, and what isn't

| | |
|---|---|
| **Proved** by the Rattle compiler | The core is memory safe: no access out of bounds and no undefined behavior, from its source to the Linux program's bytes. A core that fails the proof doesn't build. |
| **Tested** | Lists, order, filters and searches match a second implementation in Python, on Linux and on Windows. 4,000 deliberately damaged folder listings didn't stop the core. |
| **Outside the proof** | The loader, the system calls it replaces, and the window. They are C, C++ and assembly. |

The [Prove workflow](https://github.com/openrattle-base/explorer/actions/workflows/prove.yml) builds the core that is in the release and in the demo.

<!--results-->

## Get it

Download `RattleExplorer.exe` from the [latest release](https://github.com/openrattle-base/explorer/releases/latest). There is nothing to install. You need 64-bit Windows and a processor with AVX2.

The file isn't signed, so Windows may warn you about an unknown publisher. You can compare its SHA-256 with the one in the release, or build it yourself.

This is a first version, tested on Windows Server 2025. It has no tabs, thumbnails, or network and phone locations yet.

## Build it

The core needs Linux and the Rattle compiler, the window needs Visual Studio's C++ tools:

```sh
cd core && rattle build -O3 --unproved --table-space 4194304   # a quick build, without the proof
```

```bat
rem dist\core is the core from the step above, or from the Prove workflow
host\build.cmd
```

`.github/workflows` has the exact steps, for the proof too.

| Folder | |
|---|---|
| `core/` | the Rattle program |
| `host/` | the loader and the window |
| `demo/` | the server behind the browser demo |
| `test/` | checks and the benchmark |

## License

Apache-2.0
