"""Talks to LM Studio's server: which models there are, loading and unloading
them, and getting a reply."""

import json
import select
import socket
import threading
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlsplit

from errors import ApiError

# A large model takes minutes to load from a slow disk.
LOAD_TIMEOUT = 900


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

    # --- Models ---------------------------------------------------------------

    def models(self):
        """Those that can chat, which leaves out the embedding models."""
        found = []
        for model in self.request("GET", "/api/v1/models").get("models", []):
            if model.get("type") != "llm":
                continue
            can = model.get("capabilities") or {}
            thinking = can.get("reasoning") or {}
            found.append({
                "key": model["key"],
                "name": model.get("display_name") or model["key"],
                "publisher": model.get("publisher") or "",
                "parameters": model.get("params_string") or "",
                "quantization": (model.get("quantization") or {}).get("name") or "",
                "size": model.get("size_bytes") or 0,
                "context": model.get("max_context_length") or 0,
                "vision": bool(can.get("vision")),
                "tools": bool(can.get("trained_for_tool_use")),
                "thinking": {"options": thinking.get("allowed_options") or [], "default": thinking.get("default")},
                "loaded": [{"id": instance["id"], "context": (instance.get("config") or {}).get("context_length") or 0}
                           for instance in model.get("loaded_instances") or []],
            })
        return sorted(found, key=lambda model: model["name"].lower())

    def load(self, key, context=None, alone=True, again=False):
        """Returns the id that a loaded model goes by. One that is loaded already
        stays as it is, unless "again" is set. Without "context", LM Studio uses
        its own setting for the model. "alone" unloads the other models first."""
        if not isinstance(key, str) or not (context is None or type(context) is int and context > 0):
            raise ApiError(400, "The request makes no sense")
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
            body = {"model": key}
            if context:
                body["context_length"] = context
            return {"id": self.request("POST", "/api/v1/models/load", body, LOAD_TIMEOUT)["instance_id"]}

    def unload(self, instance):
        self.request("POST", "/api/v1/models/unload", {"instance_id": instance}, 60)
        return {}

    # --- Replies --------------------------------------------------------------

    def reply(self, body, client, begin, write):
        """Passes a reply on as it is written. "begin" is called once it is known
        that there is one. LM Studio stops writing when its connection closes, so
        that is done as soon as "client", the page's connection, is gone."""
        connection = self.connect()
        # http.client lets go of it once the headers are in.
        upstream = connection.sock
        upstream.settimeout(None)
        over = threading.Event()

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
                    upstream.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                return

        threading.Thread(target=watch, daemon=True).start()
        response = None
        try:
            try:
                connection.request("POST", "/v1/chat/completions", json.dumps(
                    {**body, "stream": True, "stream_options": {"include_usage": True}}),
                    {"Content-Type": "application/json"})
                response = connection.getresponse()
                if response.status >= 400:
                    raise ApiError(502, reason(response.status, response.read()))
            except (OSError, HTTPException):
                raise ApiError(502, "LM Studio closed the connection") from None
            begin()
            while True:
                try:
                    data = response.read1(65536)
                except (OSError, HTTPException):
                    return  # The page sees that the end is missing.
                if not data:
                    return
                write(data)
        finally:
            over.set()
            if response:
                response.close()
            connection.close()
