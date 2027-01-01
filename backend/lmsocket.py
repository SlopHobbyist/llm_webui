"""A connection to LM Studio the way its own SDK makes one: JSON over a WebSocket.

LM Studio's HTTP API takes only a few of the settings for a model and a reply.
This takes all of them. Each part of LM Studio has its own path: "llm" has the
models and the replies, and "files" the images.
"""

import base64
import json
import os
import socket
import struct

from errors import ApiError

TEXT, CLOSE, PING, PONG = 1, 8, 9, 10


def mask(data, key):
    """What a client sends has to be masked. As one large number, since byte by
    byte takes seconds for an image."""
    if not data:
        return data
    size = len(data)
    keys = (key * (size // 4 + 1))[:size]
    return (int.from_bytes(data, "big") ^ int.from_bytes(keys, "big")).to_bytes(size, "big")


def problem(error):
    """LM Studio's errors have a title, and sometimes a cause and what to do."""
    if not isinstance(error, dict):
        return str(error)
    parts = [error.get("title"), error.get("cause"), error.get("suggestion")]
    return "\n".join(dict.fromkeys(part.strip() for part in parts if isinstance(part, str) and part.strip())) \
        or "LM Studio reported an error"


class LmSocket:
    def __init__(self, host, port, part, timeout=20):
        """Raises OSError if there is no answer."""
        self.calls = 0
        self.socket = socket.create_connection((host, port), timeout=5)
        try:
            self.socket.settimeout(timeout)
            self.reader = self.socket.makefile("rb")
            self.open(host, port, part)
        except BaseException:
            self.socket.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        try:
            self.socket.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self.reader.close()
        self.socket.close()

    def open(self, host, port, part):
        key = base64.b64encode(os.urandom(16)).decode()
        name = f"[{host}]" if ":" in host else host
        self.socket.sendall((f"GET /{part} HTTP/1.1\r\nHost: {name}:{port}\r\n"
                             "Upgrade: websocket\r\nConnection: Upgrade\r\n"
                             f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        status = self.reader.readline().split()
        if len(status) < 2 or status[1] != b"101":
            raise ApiError(502, "LM Studio did not take the connection. It has to be version 0.4 or later")
        while self.reader.readline().strip():
            pass
        # Its SDK introduces itself like this when it has no API token.
        self.send({"authVersion": 1, "clientIdentifier": "guest:" + base64.b64encode(os.urandom(18)).decode(),
                   "clientPasskey": base64.b64encode(os.urandom(18)).decode()})
        answer = self.receive()
        if not answer.get("success"):
            raise ApiError(502, problem(answer.get("error")))

    def send_frame(self, kind, data):
        size = len(data)
        if size < 126:
            head = struct.pack(">BB", 0x80 | kind, 0x80 | size)
        elif size < 65536:
            head = struct.pack(">BBH", 0x80 | kind, 0x80 | 126, size)
        else:
            head = struct.pack(">BBQ", 0x80 | kind, 0x80 | 127, size)
        key = os.urandom(4)
        self.socket.sendall(head + key + mask(data, key))

    def send(self, message):
        self.send_frame(TEXT, json.dumps(message).encode())

    def read(self, size):
        data = self.reader.read(size)
        if len(data) < size:
            raise ConnectionError("LM Studio closed the connection")
        return data

    def receive(self):
        """The next message. Raises OSError if the connection ends."""
        message = b""
        while True:
            first, size = self.read(2)
            if size == 126:
                size = struct.unpack(">H", self.read(2))[0]
            elif size == 127:
                size = struct.unpack(">Q", self.read(8))[0]
            data = self.read(size)
            kind = first & 15
            if kind == PING:
                self.send_frame(PONG, data)
            elif kind == CLOSE:
                raise ConnectionError("LM Studio closed the connection")
            elif kind != PONG:
                message += data
                if first & 0x80:
                    return json.loads(message)

    def call(self, name, parameter=None):
        """Asks for one thing, and returns the answer."""
        self.calls += 1
        message = {"type": "rpcCall", "endpoint": name, "callId": self.calls}
        # What takes no parameter does not take null either.
        if parameter is not None:
            message["parameter"] = parameter
        self.send(message)
        while True:
            answer = self.receive()
            if answer.get("callId") != self.calls:
                continue
            if answer["type"] == "rpcError":
                raise ApiError(502, problem(answer.get("error")))
            return answer.get("result")

    def follow(self, name, parameter):
        """Starts something that takes a while, and yields what LM Studio says of it."""
        self.calls += 1
        self.send({"type": "channelCreate", "endpoint": name, "channelId": self.calls,
                   "creationParameter": parameter})
        while True:
            answer = self.receive()
            if answer.get("channelId") != self.calls:
                continue
            if answer["type"] == "channelSend":
                if "ackId" in answer:
                    self.send({"type": "channelAck", "channelId": self.calls, "ackId": answer["ackId"]})
                yield answer["message"]
            elif answer["type"] == "channelError":
                raise ApiError(502, problem(answer.get("error")))
            elif answer["type"] == "channelClose":
                return
