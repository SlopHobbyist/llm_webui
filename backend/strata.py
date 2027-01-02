"""Talks to Strata: which presets there are, starting and stopping them, and getting
a reply.

A model here is a preset of "strata launch". Starting and stopping go over that
command, and all else over the server that it starts, which is much like OpenAI's.
Settings for a reply have the names that LM Studio has for them, so that a chat keeps
them when its model changes. What the settings are called on the page is in
website/settings.js.
"""

import json
import os
import re
import shutil
import subprocess
import time
from datetime import datetime
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from urllib.parse import urlsplit

from errors import ApiError
from watch import hang_up_with

# What the keys of its models start with. LM Studio's never have a colon.
PREFIX = "strata:"
# A large model takes minutes to load from a slow disk.
LOAD_TIMEOUT = 900

# The settings a preset can be started with from here: the flag for each, and what it
# takes, which is a range or one of several words.
LOAD_SETTINGS = {
    "strata.context": ("--context", range(8192, 2 ** 20 + 1)),
    "strata.vision": ("--vision", ("off", "on", "gpu", "cpu")),
    "strata.parallel": ("--parallel", range(1, 65)),
    "strata.kv": ("--kv", ("int8", "q4_0", "k8v4", "fp16")),
    "strata.vramReserve": ("--vram-reserve-mib", range(0, 2 ** 20)),
}

# How much each family of models can think, and what it does when told nothing.
THINKING = {
    "nemochonk": (["off", "low", "high", "max"], "high"),
    "qwen4-35b-a3b": (["off", "low", "high", "xhigh"], "high"),
    "hy4-flash": (["off", "high", "max"], "high"),
    "deepseek41": (["off", "low", "medium", "high", "max"], "high"),
    "glimmer": (["low", "medium", "high", "xhigh"], "xhigh"),
    "inkling-2-mini": (["off", "low", "medium", "high", "max"], "low"),
    "ling-3.2-air": (["off", "on"], "on"),
}
OTHER_THINKING = (["off", "low", "medium", "high"], "high")

# The settings for a reply that Strata has nothing like, and those that the engines of
# some families turn down.
LACKS = ["llm.prediction.contextOverflowPolicy", "llm.prediction.llama.cpuThreads"]
PENALTIES = ["llm.prediction.repeatPenalty", "llm.prediction.llama.presencePenalty"]
FAMILY_LACKS = {"nemochonk": PENALTIES, "ling-3.2-air": PENALTIES + ["llm.prediction.minPSampling"]}


def find(command):
    """How to run Strata, as the start of a command line, or None if it is not there.
    "command" is its name, or where it is: the command itself or Strata's folder."""
    script = "strata.cmd" if os.name == "nt" else "strata"
    places = [Path(command) / "terminal" / "current" / "bin" / script, Path(command) / script]
    if command == "strata" and os.environ.get("LOCALAPPDATA"):
        # A terminal that was open before Strata was installed does not have it in its path.
        places.append(Path(os.environ["LOCALAPPDATA"]) / "Strata" / "terminal" / "current" / "bin" / script)
    found = shutil.which(command) or next((str(place) for place in places if place.is_file()), None)
    if not found:
        return None
    # Windows runs a .cmd in cmd.exe, which reads some characters in the name of a
    # preset as its own. So this does what that script does, which is to run Python.
    root = Path(found).parent.parent
    python = root / "python" / "python.exe"
    if found.lower().endswith(".cmd") and python.is_file() and (root / "strata.py").is_file():
        return [str(python), str(root / "strata.py")]
    return [found]


def sampler(name):
    """For a setting that can be off. Strata has no word for that, but a value that
    leaves out nothing."""
    off = {"top_p": 1, "min_p": 0, "repeat_penalty": 1, "presence_penalty": 0}[name]
    return lambda value: {name: value["value"] if value["checked"] else off}


def structured(value):
    if value["type"] != "json":
        return {}
    if not value.get("jsonSchema"):
        return {"response_format": {"type": "json_object"}}
    return {"response_format": {"type": "json_schema", "json_schema": {"name": "reply", "schema": value["jsonSchema"]}}}


# What each setting for a reply is in a request to Strata.
REPLY_SETTINGS = {
    "llm.prediction.temperature": lambda value: {"temperature": value},
    "llm.prediction.maxPredictedTokens": lambda value: {"max_tokens": value["value"]} if value["checked"] else {},
    "llm.prediction.stopStrings": lambda value: {"stop": value} if value else {},
    "llm.prediction.topKSampling": lambda value: {"top_k": max(0, value)},
    "llm.prediction.topPSampling": sampler("top_p"),
    "llm.prediction.minPSampling": sampler("min_p"),
    "llm.prediction.repeatPenalty": sampler("repeat_penalty"),
    "llm.prediction.llama.presencePenalty": sampler("presence_penalty"),
    "llm.prediction.reasoning.budgetTokens":
        lambda value: {"reasoning_budget_tokens": value["value"]} if value["checked"] else {},
    "llm.prediction.structured": structured,
    "strata.effort": lambda value: {"reasoning_effort": {"off": "none", "on": "high"}.get(value, value)},
}


def turn(message):
    """A message as Strata takes it."""
    parts = [{"type": "text", "text": part["text"]} if part["type"] == "text" else
             {"type": "image_url", "image_url": {"url": part["url"]}} for part in message["content"]]
    only_text = all(part["type"] == "text" for part in parts)
    return {"role": message["role"], "content": "".join(part["text"] for part in parts) if only_text else parts}


def reason(data, otherwise):
    """What an answer says went wrong."""
    try:
        error = json.loads(data)["error"]
        return str(error["message"] if isinstance(error, dict) else error)
    except (ValueError, KeyError, TypeError):
        return otherwise


def short(name):
    """What Strata calls a preset while it runs. This is its own rule for that."""
    text = re.sub(r"-{2,}", "-", re.sub(r"[^a-z0-9_-]+", "-", name.lower())).strip("-_") or "launch"
    return (text if text[0].isalpha() else "l" + text)[:48]


def seconds(text):
    try:
        return datetime.fromisoformat(text).timestamp()
    except (TypeError, ValueError, OSError):
        return 0


def thinking(family, preset):
    options, usual = THINKING.get(family, OTHER_THINKING)
    own = preset.get("effort") or {"on": usual, "off": "off"}.get(preset.get("thinking"))
    return {"options": options, "default": own if own in options else usual}


class Strata:
    id = "strata"
    name = "Strata"

    def __init__(self, command="strata"):
        self.command = find(command)
        # By the key of a running preset, its server: { url, model, secret }.
        self.servers = {}
        # By the same, the settings that it was started with from here.
        self.asked = {}

    def is_there(self):
        """Whether it can be picked."""
        return bool(self.command)

    def owns(self, key):
        return isinstance(key, str) and key.startswith(PREFIX)

    # --- The command ------------------------------------------------------------

    def run(self, *arguments, timeout=30):
        """Returns what "strata launch" printed."""
        if not self.command:
            raise ApiError(502, "Strata is not installed on the computer that runs backend/server.py")
        surroundings = {name: value for name, value in os.environ.items()
                        if name.upper() not in ("PYTHONHOME", "PYTHONPATH")}
        surroundings.update(PYTHONUTF8="1", PYTHONNOUSERSITE="1")
        try:
            # Without a window of its own, Ctrl+C here would also stop the model.
            done = subprocess.run([*self.command, "launch", *arguments], stdin=subprocess.DEVNULL,
                                  capture_output=True, encoding="utf-8", errors="replace", timeout=timeout,
                                  env=surroundings, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            raise ApiError(504, "Strata took too long to answer") from None
        except OSError as error:
            raise ApiError(502, f"Strata could not be run: {error.strerror or error}") from None
        if done.returncode:
            lines = (done.stderr.strip() or done.stdout.strip() or "Strata failed without saying why").splitlines()
            raise ApiError(502, reason(done.stdout.partition("\n")[0], lines[-1].rpartition(" error: ")[2]))
        return done.stdout

    def ask(self, *arguments, timeout=30):
        try:
            # It can go on in words after the line of JSON.
            return json.loads(self.run(*arguments, "--output", "json", timeout=timeout).partition("\n")[0])
        except ValueError:
            raise ApiError(502, "Strata's answer makes no sense") from None

    def running(self):
        """The presets that run or are being started, by their short names."""
        return {row["name"]: row for row in self.ask("--status")["running"]}

    # --- The server -------------------------------------------------------------

    def connect(self, server, method, path, body=None, timeout=20):
        """Sends a request. Returns the connection, for its answer to be read."""
        url = urlsplit(server["url"])
        connection = HTTPConnection(url.hostname, url.port, timeout=5)
        headers = {"Content-Type": "application/json"}
        if server.get("secret"):
            headers["Authorization"] = f"Bearer {server['secret']}"
        try:
            connection.connect()
            connection.sock.settimeout(timeout)
            connection.request(method, path, None if body is None else json.dumps(body), headers)
        except OSError:
            connection.close()
            raise ApiError(502, f"No answer from Strata at {server['url']}") from None
        return connection

    def request(self, server, method, path, body=None):
        connection = self.connect(server, method, path, body)
        try:
            response = connection.getresponse()
            data = response.read()
        except TimeoutError:
            raise ApiError(504, "Strata took too long to answer") from None
        except (OSError, HTTPException):
            raise ApiError(502, "Strata closed the connection") from None
        finally:
            connection.close()
        if response.status >= 400:
            raise ApiError(502, reason(data, f"Strata answered with error {response.status}"))
        try:
            return json.loads(data)
        except ValueError:
            raise ApiError(502, "Strata's answer makes no sense") from None

    def server(self, key):
        if key not in self.servers:
            self.models()
        if key not in self.servers:
            raise ApiError(404, "Strata no longer runs this model")
        return self.servers[key]

    # --- Models -----------------------------------------------------------------

    def models(self):
        """The presets, and what runs without being one."""
        rows = self.running()
        found = []
        servers = {}
        for preset in self.ask("--list-presets")["presets"]:
            found.append(self.about(preset, rows.pop(short(preset["name"]), None), servers))
        for row in rows.values():
            if row["state"] == "ready":
                found.append(self.about({"name": row["name"]}, row, servers))
        self.servers = servers
        return sorted(found, key=lambda model: model["name"].lower())

    def about(self, preset, row, servers):
        key = PREFIX + preset["name"]
        family = preset.get("family")
        context = preset.get("context") or 0
        vision = preset.get("vision") != "off"
        loaded = []
        if row and row["state"] == "ready":
            server = servers[key] = {"url": row["url"], "model": "strata", "secret": None}
            try:
                health = self.request(server, "GET", "/health")
                server["model"] = health["model"]
                # It says what runs, which can have been started with other settings.
                family = family or health.get("family")
                vision = bool(health.get("images"))
                loaded.append({"id": key, "context": health.get("max_context") or context})
                if health.get("api_key"):
                    before = self.servers.get(key) or {}
                    server["secret"] = before.get("secret") or \
                        self.run("--show-key", f"--preset={preset['name']}").strip()
            except (ApiError, KeyError):
                # It is there all the same, and can be unloaded.
                loaded = loaded or [{"id": key, "context": context}]
        else:
            self.asked.pop(key, None)
        build = preset.get("model") or Path(preset.get("model_path") or "").name
        usual = {"strata.context": preset.get("context"), "strata.vision": preset.get("vision"),
                 "strata.parallel": preset.get("parallel"), "strata.kv": preset.get("kv")}
        return {
            "key": key,
            "name": preset["name"],
            "backend": self.name,
            "detail": " ".join(filter(None, [family, build])),
            "publisher": "",
            "parameters": "",
            "quantization": "",
            "bits": 0,
            "size": 0,
            "context": context or (loaded[0]["context"] if loaded else 0),
            "used": seconds(preset.get("last_used")),
            "vision": vision,
            "tools": False,
            "thinking": thinking(family, preset),
            "lacks": LACKS + FAMILY_LACKS.get(family, []),
            "usual": {name: value for name, value in usual.items() if value is not None},
            "loaded": loaded,
        }

    def check_load(self, settings, trusted):
        if not isinstance(settings, dict) or not LOAD_SETTINGS.keys() >= settings.keys():
            raise ApiError(400, "The request makes no sense")
        for name, value in settings.items():
            flag, takes = LOAD_SETTINGS[name]
            # A bool would pass as a number.
            if type(value) not in (int, str) or value not in takes:
                raise ApiError(400, f"Strata cannot be started with {flag} {value}")

    def flags(self, key, settings):
        flags = [f"--preset={key.removeprefix(PREFIX)}"]
        for name, value in settings.items():
            flags += [LOAD_SETTINGS[name][0], str(value)]
        return flags

    def plan(self, key, settings):
        return self.ask(*self.flags(key, settings), "--plan", timeout=60)["plan"]

    def prepare(self, key, settings):
        """Finds out whether it can be started, before other models are unloaded."""
        # Strata would download what is missing, without asking and for hours.
        missing = (self.plan(key, settings).get("download") or {}).get("gb") or 0
        if missing:
            raise ApiError(400, f"Strata has to download {missing:.0f} GB for this first. Start it in a terminal once: "
                                f"strata launch --preset \"{key.removeprefix(PREFIX)}\"")

    def load(self, key, settings):
        """Starts a preset and returns the id that it goes by once it runs. What
        "settings" leaves out is as the preset has it."""
        # One that is being started from elsewhere can only be waited for.
        until = time.monotonic() + LOAD_TIMEOUT
        while self.running().get(short(key.removeprefix(PREFIX)), {}).get("state") == "starting":
            if time.monotonic() > until:
                raise ApiError(504, "Strata took too long to load the model")
            time.sleep(1)
        # Another one at the same port is stopped for it, since only one can be there.
        self.ask(*self.flags(key, settings), "--no-tui", "--yes", "--restart", timeout=LOAD_TIMEOUT)
        self.asked[key] = settings
        return {"id": key}

    def unload(self, key):
        self.run("--stop", f"--preset={key.removeprefix(PREFIX)}", timeout=200)
        self.servers.pop(key, None)
        return {}

    def estimate(self, key, settings):
        """What Strata says of starting it. That has no estimate of the memory."""
        plan = self.plan(key, settings)
        download = plan.get("download") or {}
        size = (plan.get("model") or {}).get("model_gb")
        said = [f"{size:.0f} GB model." if size else "", download.get("text") or "", *(plan.get("warnings") or [])]
        return {"text": " ".join(filter(None, said)), "fits": not download.get("gb")}

    def settings(self, key):
        """What a running one was started with from here, and what its replies go by
        unless they are told otherwise."""
        usual = self.request(self.server(key), "GET", "/props")["default_generation_settings"]["params"]
        reply = {name: usual[own] for name, own in (("llm.prediction.temperature", "temperature"),
                                                    ("llm.prediction.topKSampling", "top_k")) if own in usual}
        reply.update({name: {"checked": True, "value": usual[own]}
                      for name, own in (("llm.prediction.topPSampling", "top_p"),
                                        ("llm.prediction.minPSampling", "min_p")) if own in usual})
        return {"load": {}, "asked": self.asked.get(key, {}), "reply": reply}

    def count(self, key, text):
        return {"tokens": self.request(self.server(key), "POST", "/tokenize", {"prompt": text})["count"]}

    # --- Replies ----------------------------------------------------------------

    def reply(self, body, client, begin, write):
        """Passes a reply on as it is written, in pieces that website/api.js reads.
        "begin" is called once it is known that there is one. Strata stops writing
        when its connection closes, which is as soon as "client" is gone."""
        server = self.server(body.get("model"))
        wanted = {"model": server["model"], "stream": True}
        try:
            for name, value in body["settings"].items():
                wanted.update(REPLY_SETTINGS[name](value))
            wanted["messages"] = [turn(message) for message in body["messages"]]
            last = wanted["messages"][-1]
            if last["role"] == "assistant":
                wanted["continue_final_message"] = True
                # Without its thoughts, the model does not go on with the reply but
                # starts to think in it, and may not find an end.
                if body["messages"][-1].get("thinking"):
                    last["reasoning_content"] = body["messages"][-1]["thinking"]
        except (KeyError, IndexError, TypeError, AttributeError):
            raise ApiError(400, "The request makes no sense") from None

        def tell(piece):
            write(b"data: " + json.dumps(piece).encode() + b"\n\n")

        # A long chat can take minutes to read before the first word.
        connection = self.connect(server, "POST", "/v1/chat/completions", wanted, None)
        stop_watching = hang_up_with(client, connection.sock)
        begun = False
        end = None
        try:
            for news in self.news(connection):
                if not begun:
                    begun = True
                    begin()
                for choice in news.get("choices") or []:
                    delta = choice.get("delta") or {}
                    for kind, name in (("thinking", "reasoning_content"), ("text", "content")):
                        if delta.get(name):
                            tell({kind: delta[name]})
                    if choice.get("finish_reason"):
                        used = news.get("usage") or {}
                        end = {"finish": choice["finish_reason"], "tokens": used.get("completion_tokens"),
                               "total": used.get("total_tokens")}
            if not begun:
                raise ApiError(502, "Strata closed the connection")
            # Without an end, the page sees that it is missing.
            if end:
                tell(end)
        except ApiError as error:
            if not begun:
                raise
            tell({"error": str(error)})
        finally:
            stop_watching()
            connection.close()

    def news(self, connection):
        """Each thing that Strata says while it writes."""
        try:
            response = connection.getresponse()
            if response.status >= 400:
                raise ApiError(502, reason(response.read(), f"Strata answered with error {response.status}"))
        except (OSError, HTTPException):
            raise ApiError(502, "Strata closed the connection") from None
        with response:
            while True:
                try:
                    line = response.readline()
                except (OSError, HTTPException):
                    return
                data = line.removeprefix(b"data:").strip()
                if not line or data == b"[DONE]":
                    return
                # The others are empty, or only say that it is still there.
                if not line.startswith(b"data:"):
                    continue
                news = json.loads(data)
                if "error" in news:
                    raise ApiError(502, reason(data, "Strata could not finish the reply"))
                yield news
