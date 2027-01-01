# LLM WebUI

## About

Simple webui for "lm studio". For local use over LAN.

It has chats with any model in LM Studio: streamed replies with Markdown, code and math, thinking, images and text files, several versions of a reply, and editing what was said. The Models tab lists the models with what each can do (vision, tool use, reasoning), sorts them by size, last use and more, and loads and unloads them.

It has LM Studio's settings for loading a model (the gear above the chat, or the sliders icon in the Models tab) and for its replies (the options beside the chat), with presets. What you do not change stays as LM Studio has it.

## Running

1. Clone this repository together with its submodule:

   ```
   git clone --recurse-submodules https://github.com/SlopHobbyist/llm_webui
   ```

   If you already cloned it without the submodule, run `git submodule update --init` in it.
2. Start the server in [LM Studio](https://lmstudio.ai/), in its Developer tab. It needs LM Studio 0.4 or later.
3. Run `python backend/server.py` and open http://localhost:8001/. It needs Python 3.11 or later and nothing else.

To use it from another device, open port 8001 at this computer's address. LM Studio itself does not have to be reachable from there, since this server passes everything on.

## Settings

If LM Studio is not on port 1234 of the same computer, copy `config.example.toml` to `config.toml` and change it there. Start the server again afterwards.

| Setting | What it is | Default |
| --- | --- | --- |
| `lmstudio` | The address of LM Studio's server | `http://127.0.0.1:1234` |
| `chats` | The folder that chats are saved in | `chats`, in this repository |
| `port` | The port for this page | `8001` |

`--lmstudio`, `--chats` and `--port` do the same for one run.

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