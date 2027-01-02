"""Serves the page, keeps the chats, and passes on what the page asks of LM Studio
or Strata.

They are asked from here and not by the page itself, so that only this server has
to be reachable from other devices.

Run "python backend/server.py", then open http://localhost:8001/. It needs
nothing but Python. It is open to the whole network and asks for no password.

Where they are comes from config.toml. See config.example.toml.
"""

import argparse
import json
import os
import socket
import sys
import tomllib
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import ip_address
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from backends import Backends
from chats import Chats
from errors import ApiError
from lmstudio import LmStudio
from strata import Strata

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config.toml"
# The backend that was picked on the page.
PICKED = ROOT / "backend.json"
LMSTUDIO = "http://127.0.0.1:1234"
STRATA = "strata"
PORT = 8001

# The page uses these two folders. Nothing else in the repository is served.
SERVED = [ROOT / "website", ROOT / "vendored"]
# Images are part of a chat, so one can get large.
MAX_BODY = 200 * 1024 * 1024

# main() puts in what config.toml and the command line say.
backends = Backends(LmStudio(LMSTUDIO), Strata(STRATA), PICKED)
chats = Chats(ROOT / "chats")


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    # Windows can have these wrong in its registry, and a browser refuses a
    # script that is not labeled as one.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        # Checked on each load, so that an edit to the page shows.
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, value, status=200):
        data = json.dumps(value).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def answer(self, work):
        """Sends what "work" returns, or what went wrong."""
        try:
            self.send_json(work())
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except OSError as error:
            if isinstance(error, ConnectionError):
                raise
            self.send_json({"error": error.strerror or str(error)}, 500)

    def route(self):
        """The path, and the id that came with it."""
        url = urlsplit(self.path)
        return url.path, parse_qs(url.query).get("id", [""])[0]

    def do_GET(self):
        route, name = self.route()
        if route == "/":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", "/website/")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif route == "/api/models":
            self.answer(self.models)
        elif route == "/api/settings":
            self.answer(lambda: backends.of(name).settings(name))
        elif route == "/api/chats":
            self.answer(lambda: {"chats": chats.list()})
        elif route == "/api/chat":
            self.answer(lambda: chats.read(name))
        elif self.is_served():
            super().do_GET()
        else:
            self.send_error(404)

    def models(self):
        used, models, problem = backends.models()
        return {"backend": used and used.id,
                "backends": [{"id": backend.id, "name": backend.name, "there": backend.is_there()}
                             for backend in backends.all],
                "address": backends.lmstudio.address, "threads": backends.lmstudio.threads(),
                "arguments": self.is_here(), "models": models, "problem": problem}

    def estimate(self, key, settings):
        backend = backends.of(key)
        backend.check_load(settings, self.is_here())
        return backend.estimate(key, settings)

    def do_HEAD(self):
        if self.is_served():
            super().do_HEAD()
        else:
            self.send_error(404)

    def body(self):
        """The JSON that came with a request to change something. None if it is
        turned down, which has then been answered."""
        # After a request that is turned down, its body is still unread.
        self.close_connection = True
        # A page on some other site must not be able to do things here.
        if urlsplit(self.headers.get("Origin", "")).netloc != self.headers.get("Host"):
            return self.send_json({"error": "Only this page can do that"}, 403)
        length = self.headers.get("Content-Length", "")
        if not length.isdigit() or int(length) > MAX_BODY:
            return self.send_json({"error": "That is too much at once"}, 413)
        try:
            body = json.loads(self.rfile.read(int(length)))
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return self.send_json({"error": "The request makes no sense"}, 400)
        return body

    def change(self, actions):
        """Runs the action for the path. Each takes the id and the body."""
        route, name = self.route()
        if route not in actions:
            self.close_connection = True
            return self.send_error(404)
        body = self.body()
        if body is not None:
            actions[route](name, body)

    def do_PUT(self):
        self.change({
            "/api/chat": lambda name, body: self.answer(
                lambda: chats.save(name, body.get("chat"), body.get("version"))),
        })

    def do_DELETE(self):
        self.change({"/api/chat": lambda name, body: self.answer(lambda: chats.delete(name))})

    def do_POST(self):
        self.change({
            "/api/backend": lambda _, body: self.answer(lambda: backends.pick(body.get("id"))),
            "/api/load": lambda _, body: self.answer(lambda: backends.load(
                body.get("model"), body.get("settings"), body.get("alone") is not False, body.get("again") is True,
                self.is_here())),
            "/api/estimate": lambda _, body: self.answer(lambda: self.estimate(
                body.get("model"), body.get("settings"))),
            "/api/count": lambda _, body: self.answer(lambda: backends.of(body.get("id")).count(
                body["id"], str(body.get("text")))),
            "/api/unload": lambda _, body: self.answer(lambda: backends.of(body.get("id")).unload(body["id"])),
            "/api/reply": lambda _, body: self.reply(body),
        })

    def reply(self, body):
        def begin():
            # It has no length, so it ends when the connection does.
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Connection", "close")
            self.end_headers()

        try:
            backends.of(body.get("model")).reply(body, self.connection, begin, self.wfile.write)
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)

    def is_here(self):
        """Whether the page is open on this same computer, at its own address. By
        another name it could be a page from elsewhere that pretends to be this."""
        try:
            return ip_address(self.client_address[0].removeprefix("::ffff:")).is_loopback and \
                urlsplit("//" + self.headers.get("Host", "")).hostname in ("localhost", "127.0.0.1", "::1")
        except ValueError:
            return False

    def is_served(self):
        file = Path(self.translate_path(self.path)).resolve()
        return any(file.is_relative_to(folder) for folder in SERVED)

    def list_directory(self, path):
        self.send_error(404)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows this would let two servers share the port, with either one
    # answering. Without it the second says that the port is taken.
    allow_reuse_address = os.name != "nt"
    address_family = socket.AF_INET6

    def server_bind(self):
        # IPv4 as well. "localhost" is tried as IPv6 first.
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def handle_error(self, request, client_address):
        # Stopping a reply closes its connection, which is nothing to report.
        if not isinstance(sys.exception(), ConnectionError):
            super().handle_error(request, client_address)


def read_config():
    """What config.toml sets. Without the file, nothing."""
    try:
        config = tomllib.loads(CONFIG.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as error:
        raise SystemExit(f"Could not read {CONFIG.name}: {error}\n"
                         "Addresses and paths have to be in 'single quotes'.") from None
    types = {"lmstudio": str, "strata": str, "chats": str, "port": int}
    for name, value in config.items():
        if name not in types:
            raise SystemExit(f"{CONFIG.name} has an unknown setting: {name}")
        if type(value) is not types[name]:
            raise SystemExit(f"In {CONFIG.name}, {name} has to be " +
                             ("a number" if types[name] is int else "in 'single quotes'"))
    # A relative path is from the folder that config.toml is in.
    if "chats" in config:
        config["chats"] = (ROOT / config["chats"]).resolve()
    return config


def main():
    global backends
    config = read_config()
    parser = argparse.ArgumentParser(description="Serves LLM WebUI.",
                                     epilog="These go before what config.toml says.")
    parser.add_argument("--port", type=int, default=config.get("port", PORT), help="the port for the page")
    parser.add_argument("--backend", choices=[backend.id for backend in backends.all],
                        help="what runs the models. Without it, that is what was last picked on the page")
    parser.add_argument("--lmstudio", default=config.get("lmstudio", LMSTUDIO),
                        help="the address of LM Studio's server")
    parser.add_argument("--strata", default=config.get("strata", STRATA),
                        help="Strata's command, or the folder that it is installed in")
    parser.add_argument("--chats", type=Path, default=config.get("chats", chats.folder),
                        help="the folder that chats are saved in")
    options = parser.parse_args()
    chats.folder = options.chats
    try:
        lmstudio = LmStudio(options.lmstudio)
    except ValueError as error:
        raise SystemExit(f"{options.lmstudio} is not an address for LM Studio: {error}") from None
    strata = Strata(options.strata)
    # Only one that was asked for has to be there.
    if not strata.command and options.strata != STRATA:
        raise SystemExit(f"There is no Strata at {options.strata}")
    backends = Backends(lmstudio, strata, PICKED)
    if options.backend:
        try:
            backends.pick(options.backend, keep=False)
        except ApiError as error:
            raise SystemExit(str(error)) from None
    else:
        backends.pick_last()
    try:
        server = Server(("::", options.port), Handler)
    except OSError:
        raise SystemExit(f"Port {options.port} is taken. Is another server still running?") from None
    used, _, problem = backends.models()
    print(f"The models are from {used.name}" if used else "The page will ask which backend to use", flush=True)
    if problem:
        print(problem, flush=True)
    print(f"LLM WebUI is at http://localhost:{options.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
