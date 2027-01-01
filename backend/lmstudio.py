"""Talks to LM Studio's server: which models there are, loading and unloading
them, and getting a reply.

The list of models comes from its HTTP API. Everything that takes settings goes
over lmsocket.py, by the names that LM Studio has for them. What the settings are
called on the page is in website/settings.js.
"""

import json
import os
import select
import socket
import threading
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from urllib.parse import urlsplit

from errors import ApiError
from lmsocket import LmSocket

# A large model takes minutes to load from a slow disk.
LOAD_TIMEOUT = 900

# The settings a model can be loaded with from here. LM Studio has a few more, of
# which some name files on its computer.
LOAD_SETTINGS = {"load.gpuStrictVramCap"} | {"llm.load." + name for name in (
    "contextLength", "numParallelSessions", "useUnifiedKvCache", "offloadKVCacheToGpu", "loadMode", "lazyMode",
    "seed", "flashAttention", "promptTemplate",
    "speculativeDecoding.draftSimple", "speculativeDecoding.draftMtp", "speculativeDecoding.draftModel",
    "speculativeDecoding.draftMaxTokens", "speculativeDecoding.draftMinTokens",
    "speculativeDecoding.draftMinContinueProbability",
    "llama.acceleration.offloadRatio", "llama.cpuThreadPoolSize", "llama.evalBatchSize", "llama.physicalBatchSize",
    "llama.contextCheckpoints", "llama.reasoningBudgetMessage", "llama.ropeFrequencyBase",
    "llama.ropeFrequencyScale", "llama.kCacheQuantizationType", "llama.vCacheQuantizationType",
    "llama.argumentsOverride")}
# Arguments for llama.cpp can have it write files, so these are only for the
# computer that this server runs on.
ARGUMENTS = "llm.load.llama.argumentsOverride"
# With one of these set, LM Studio must not fit the model to the memory by itself.
BY_HAND = {"load.gpuStrictVramCap", "llm.load.contextLength", "llm.load.llama.acceleration.offloadRatio"}
REPLY_SETTINGS = ("llm.prediction.", "ext.virtualModel.customField.")


def fields(settings):
    return {"fields": [{"key": key, "value": value} for key, value in settings.items()]}


def layers(settings):
    """Settings as LM Studio takes them. These go before its own."""
    return {"layers": [{"layerName": "apiOverride", "config": fields(settings)}]}


def by_name(config):
    return {field["key"]: field.get("value") for field in config["fields"]}


def which(instance):
    return {"type": "query", "query": {"identifier": instance}}


def check_load(settings, trusted):
    if not isinstance(settings, dict) or not LOAD_SETTINGS.issuperset(settings):
        raise ApiError(400, "The request makes no sense")
    if ARGUMENTS in settings and not trusted:
        raise ApiError(403, "Arguments for llama.cpp can only be set on the computer that runs backend/server.py")


def reason(status, data):
    """LM Studio words an error in one of several ways."""
    try:
        error = json.loads(data)
        if isinstance(error, dict):
            error = error.get("error", error.get("message"))
        if isinstance(error, dict):
            error = error.get("message")
    except ValueError:
        error = None
    return str(error) if error else f"LM Studio answered with error {status}"


class LmStudio:
    def __init__(self, address):
        self.address = address.rstrip("/")
        url = urlsplit(self.address)
        if url.scheme != "http" or not url.hostname:
            raise ValueError("the address has to start with http://")
        self.host = url.hostname
        self.port = url.port or 80
        # Two loads at once could each find that the model is not loaded yet.
        self.loading = threading.Lock()
        # By the id of a loaded model, the settings that it was loaded with from here,
        # and what LM Studio made of them.
        self.asked = {}

    def connect(self):
        connection = HTTPConnection(self.host, self.port, timeout=5)
        try:
            connection.connect()
        except OSError:
            raise ApiError(502, f"No answer from LM Studio at {self.address}. Is its server running?") from None
        return connection

    def request(self, method, path, body=None, timeout=20):
        connection = self.connect()
        try:
            connection.sock.settimeout(timeout)
            connection.request(method, path, None if body is None else json.dumps(body),
                               {"Content-Type": "application/json"})
            response = connection.getresponse()
            data = response.read()
        except TimeoutError:
            raise ApiError(504, "LM Studio took too long to answer") from None
        except (OSError, HTTPException):
            raise ApiError(502, "LM Studio closed the connection") from None
        finally:
            connection.close()
        if response.status >= 400:
            raise ApiError(502, reason(response.status, data))
        try:
            return json.loads(data)
        except ValueError:
            raise ApiError(502, "LM Studio's answer makes no sense") from None

    def socket(self, part="llm", timeout=20):
        try:
            return LmSocket(self.host, self.port, part, timeout)
        except OSError:
            raise ApiError(502, f"No answer from LM Studio at {self.address}. Is its server running?") from None

    def call(self, name, parameter=None, part="llm"):
        with self.socket(part) as link:
            try:
                return link.call(name, parameter)
            except TimeoutError:
                raise ApiError(504, "LM Studio took too long to answer") from None
            except OSError:
                raise ApiError(502, "LM Studio closed the connection") from None

    def is_here(self):
        """Whether it runs on this same computer."""
        return self.host in ("localhost", "127.0.0.1", "::1")

    def threads(self):
        """How many threads its processor has, if it is this one."""
        return os.cpu_count() if self.is_here() else None

    # --- Models ---------------------------------------------------------------

    def last_loaded(self):
        """When each model was last loaded, in seconds, by its key. LM Studio's API
        does not say, but a file of its own does. Nothing is promised of that file,
        so without it, or with another one than expected, this has no models."""
        if not self.is_here():
            return {}
        try:
            try:
                home = Path((Path.home() / ".lmstudio-home-pointer").read_text(encoding="utf-8").strip())
            except OSError:
                home = Path.home() / ".lmstudio"
            data = json.loads((home / ".internal" / "model-data.json").read_bytes())
            times = {file: about.get("lastLoadedTimestamp") for file, about in data["json"]}
            # The file goes by where a model is, and the API by its key.
            return {model["modelKey"]: times[model["indexedModelIdentifier"]] / 1000
                    for model in self.call("listDownloadedModels", part="system")
                    if times.get(model["indexedModelIdentifier"])}
        except (ApiError, OSError, ValueError, KeyError, TypeError, AttributeError):
            return {}

    def models(self):
        """Those that can chat, which leaves out the embedding models."""
        found = []
        used = self.last_loaded()
        for model in self.request("GET", "/api/v1/models").get("models", []):
            if model.get("type") != "llm":
                continue
            can = model.get("capabilities") or {}
            thinking = can.get("reasoning") or {}
            quantization = model.get("quantization") or {}
            found.append({
                "key": model["key"],
                "name": model.get("display_name") or model["key"],
                "publisher": model.get("publisher") or "",
                "parameters": model.get("params_string") or "",
                "quantization": quantization.get("name") or "",
                "bits": quantization.get("bits_per_weight") or 0,
                "size": model.get("size_bytes") or 0,
                "context": model.get("max_context_length") or 0,
                "used": used.get(model["key"]) or 0,
                "vision": bool(can.get("vision")),
                "tools": bool(can.get("trained_for_tool_use")),
                "thinking": {"options": thinking.get("allowed_options") or [], "default": thinking.get("default")},
                "loaded": [{"id": instance["id"], "context": (instance.get("config") or {}).get("context_length") or 0}
                           for instance in model.get("loaded_instances") or []],
            })
        return sorted(found, key=lambda model: model["name"].lower())

    def load(self, key, settings, alone=True, again=False, trusted=False):
        """Returns the id that a loaded model goes by. One that is loaded already
        stays as it is, unless "again" is set. What "settings" leaves out is as LM
        Studio has it for the model. "alone" unloads the other models first."""
        if not isinstance(key, str):
            raise ApiError(400, "The request makes no sense")
        check_load(settings, trusted)
        with self.loading:
            models = self.models()
            model = next((model for model in models if model["key"] == key), None)
            if not model:
                raise ApiError(404, f"LM Studio no longer has {key}")
            if model["loaded"] and not again:
                return {"id": model["loaded"][0]["id"]}
            for other in models:
                if other is model or alone:
                    for instance in other["loaded"]:
                        self.unload(instance["id"])
            by_hand = {"llm.load.llama.autoFit": False} if BY_HAND.intersection(settings) else {}
            with self.socket(timeout=LOAD_TIMEOUT) as link:
                try:
                    for news in link.follow("loadModel", {"modelKey": key,
                                                          "loadConfigStack": layers({**settings, **by_hand})}):
                        if news["type"] == "success":
                            instance = news["info"]["identifier"]
                            self.asked[instance] = (settings, by_name(
                                link.call("getLoadConfig", {"specifier": which(instance)})))
                            return {"id": instance}
                except TimeoutError:
                    raise ApiError(504, "LM Studio took too long to load the model") from None
                except OSError:
                    pass
            raise ApiError(502, "LM Studio closed the connection")

    def estimate(self, key, settings, trusted=False):
        """The memory that a model would take, in bytes."""
        if not isinstance(key, str):
            raise ApiError(400, "The request makes no sense")
        check_load(settings, trusted)
        # It only works out the context when the model is not fitted by itself.
        usage = self.call("estimateModelUsage", {
            "modelKey": key, "loadConfigStack": layers({**settings, "llm.load.llama.autoFit": False})})
        return {"gpu": usage["memory"]["totalVramBytes"], "total": usage["memory"]["totalBytes"],
                "fits": usage["passesGuardrails"]}

    def settings(self, instance):
        """What a loaded model was loaded with, which part of that was asked for
        from here, and what its replies go by unless they are told otherwise."""
        load = by_name(self.call("getLoadConfig", {"specifier": which(instance)}))
        # LM Studio can have loaded it again by itself, under the same id.
        asked, before = self.asked.get(instance, ({}, None))
        return {"load": load, "asked": asked if load == before else {},
                "reply": by_name(self.call("getBasePredictionConfig", {"specifier": which(instance)}))}

    def count(self, instance, text):
        return {"tokens": self.call("countTokens", {"specifier": which(instance), "inputString": text})["tokenCount"]}

    def unload(self, instance):
        self.request("POST", "/api/v1/models/unload", {"instance_id": instance}, 60)
        return {}

    # --- Replies --------------------------------------------------------------

    def history(self, messages, files):
        """The messages as LM Studio takes them. It wants each image uploaded, and
        keeps it for as long as the connection "files" is open."""
        turns = []
        for message in messages:
            content = []
            for part in message["content"]:
                if part["type"] == "text":
                    content.append({"type": "text", "text": part["text"]})
                    continue
                name = part.get("name") or "image.jpg"
                file = files().call("uploadFileBase64", {"name": name, "contentBase64": part["url"].partition(",")[2]})
                content.append({"type": "file", "name": name, "identifier": file["identifier"],
                                "sizeBytes": file["sizeBytes"], "fileType": file["fileType"]})
            turns.append({"role": message["role"], "content": content})
        return {"messages": turns}

    def reply(self, body, client, begin, write):
        """Passes a reply on as it is written, in pieces that website/api.js reads.
        "begin" is called once it is known that there is one. LM Studio stops
        writing when its connection closes, so that is done as soon as "client",
        the page's connection, is gone."""
        settings = body.get("settings")
        if not isinstance(settings, dict) or not all(key.startswith(REPLY_SETTINGS) for key in settings):
            raise ApiError(400, "The request makes no sense")
        link = self.socket()
        uploads = []
        over = threading.Event()

        def files():
            if not uploads:
                uploads.append(self.socket("files", 60))
            return uploads[0]

        def watch():
            while not over.is_set():
                try:
                    if not select.select([client], [], [], 0.25)[0]:
                        continue
                    if client.recv(1, socket.MSG_PEEK):
                        return
                except (OSError, ValueError):
                    pass
                try:
                    link.socket.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                return

        def tell(piece):
            write(b"data: " + json.dumps(piece).encode() + b"\n\n")

        begun = False
        threading.Thread(target=watch, daemon=True).start()
        try:
            try:
                history = self.history(body["messages"], files)
            except (KeyError, TypeError, AttributeError):
                raise ApiError(400, "The request makes no sense") from None
            # A long chat can take minutes to read before the first word.
            link.socket.settimeout(None)
            pieces = link.follow("predict", {"modelSpecifier": which(body.get("model")), "history": history,
                                             "predictionConfigStack": layers(settings)})
            while True:
                try:
                    news = next(pieces, None)
                except OSError:
                    if begun:
                        return  # The page sees that the end is missing.
                    raise ApiError(502, "LM Studio closed the connection") from None
                if news is None:
                    return
                if news["type"] not in ("fragment", "success"):
                    continue
                if not begun:
                    begun = True
                    begin()
                if news["type"] == "success":
                    stats = news["stats"]
                    return tell({"finish": stats["stopReason"], "tokens": stats.get("predictedTokensCount"),
                                 "total": stats.get("totalTokensCount")})
                piece = news["fragment"]
                # The tags around the thinking are not for reading.
                kind = {"none": "text", "reasoning": "thinking"}.get(piece["reasoningType"])
                if kind and piece["content"]:
                    tell({kind: piece["content"]})
        except ApiError as error:
            if not begun:
                raise
            tell({"error": str(error)})
        finally:
            over.set()
            for connection in [link, *uploads]:
                connection.close()
