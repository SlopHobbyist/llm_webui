# LLM WebUI

## About

Simple webui for "lm studio" and "strata". For local use over LAN.

You pick which of the two runs the models. It has chats with any model in LM Studio or any preset of Strata: streamed replies with Markdown, code and math, thinking, images and text files, several versions of a reply, and editing what was said. The Models tab lists the models with what each can do (vision, tool use, reasoning), sorts them by size, last use and more, and loads and unloads them.

It has LM Studio's settings for loading a model (the gear above the chat, or the sliders icon in the Models tab) and for its replies (the options beside the chat), with presets. What you do not change stays as LM Studio has it.

With [Strata](https://github.com/Niko1221/Strata), its presets are the models. See [Strata](#strata) below.

## Running

1. Clone this repository together with its submodule:

   ```
   git clone --recurse-submodules https://github.com/SlopHobbyist/llm_webui
   ```

   If you already cloned it without the submodule, run `git submodule update --init` in it.
2. Start the server in [LM Studio](https://lmstudio.ai/), in its Developer tab. It needs LM Studio 0.4 or later. With only Strata, there is nothing to start.
3. Run `python backend/server.py` and open http://localhost:8001/. It needs Python 3.11 or later and nothing else.

To use it from another device, open port 8001 at this computer's address. LM Studio and Strata do not have to be reachable from there, since this server passes everything on.

## Backend

The page asks whether to use LM Studio or Strata when it is first opened. To switch, use Backend in the Settings tab. The pick counts for every device and is kept in `backend.json` for the next start.

`python backend/server.py --backend lmstudio` or `--backend strata` picks one for that run, without a question. It can still be switched on the page.

A chat keeps its model. If that is from the other backend, switch back or pick another model to go on with it. Switching does not unload anything, but see "One model at a time" under [Strata](#strata).

## Settings

If LM Studio is not on port 1234 of the same computer, or Strata is not found, copy `config.example.toml` to `config.toml` and change it there. Start the server again afterwards.

| Setting | What it is | Default |
| --- | --- | --- |
| `lmstudio` | The address of LM Studio's server | `http://127.0.0.1:1234` |
| `strata` | Strata's command, or the folder that it is installed in | `strata` |
| `chats` | The folder that chats are saved in | `chats`, in this repository |
| `port` | The port for this page | `8001` |

`--lmstudio`, `--strata`, `--chats` and `--port` do the same for one run.

## Strata

Each preset that `strata launch --list-presets` shows is a model here. To add one, save it in a terminal, with `strata launch` or `--save-preset`.

- Loading one runs `strata launch --preset NAME --no-tui`, and unloading it `strata launch --stop --preset NAME`. One that was started in a terminal shows as loaded, and can be used and unloaded as well.
- Its load settings (the gear) go before those of the preset, which stays as it is. Setting Vision to Off is the same as `--vision off`.
- "One model at a time" counts for LM Studio and Strata together: loading a model in one also unloads those in the other. While it is off, a preset still replaces another one on the same port.
- A preset with files that are not downloaded yet is not started from here. Start it in a terminal once.
- Strata has to be on the computer that runs `backend/server.py`.

## Settings of a model

- Settings for loading a model and presets are remembered by the browser, on each device. The options of a chat are saved with the chat.
- A draft model is set when the model is loaded, since LM Studio's llama.cpp engine does not take one for a single reply.
- The llama.cpp arguments override is only there when the page is open on the computer that runs the server, at `localhost`. Such arguments can write files, and the page has no password.

## Chats

Each chat is a JSON file in the `chats` folder, with its images inside it. All devices share them, and there is no password: anyone who can open the page can read, change and delete every chat.

## Licenses

- This repository is licensed under GNU GPLv3. See `./LICENSE.txt` for more info.
- [Wavefront](https://github.com/SlopHobbyist/web-design-wavefront) design language is licensed under GNU GPLv3.
- Font and icon licenses:
  - **Sora** (`Sora-*.woff2`): Copyright 2019 The Sora Project Authors. Licensed under SIL Open Font License 1.1. See `./vendored/web-design-wavefront/assets/fonts/Sora-OFL.txt`.
  - **Roboto** (`Roboto-*.woff2`): Copyright 2011 The Roboto Project Authors. Licensed under SIL Open Font License 1.1. See `./vendored/web-design-wavefront//assets/fonts/Roboto-OFL.txt`.
  - **Roboto Mono** (`RobotoMono-*.woff2`): Copyright 2015 The Roboto Mono Project Authors. Licensed under SIL Open Font License 1.1. See `./vendored/web-design-wavefront//assets/fonts/RobotoMono-OFL.txt`.
  - **Material Icons** (`./vendored/web-design-wavefront/assets/icons.svg`, and the few outlines in `design_language.css` that `ICONS.txt` lists): Copyright Google. Licensed under Apache License 2.0. See `./vendored/web-design-wavefront//assets/icons-LICENSE.txt`.

  
## Disclosure

> **Note**: This entire project was written by AI (Claude Code: Opus 5.6). All code, architecture decisions, and implementation details were generated through AI assistance.
>
> I am a strong advocate for never mixing generated code into real repos. Projects like these should clearly disclose as such. I even have separate Github accounts for AI projects vs handwritten ones.