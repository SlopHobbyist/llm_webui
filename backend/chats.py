"""The saved chats: one JSON file for each, in one folder.

A chat is what website/script.js makes of it. This only looks at the title and
the model, for the list.
"""

import hashlib
import json
import os
import re
import threading

from errors import ApiError

ID = re.compile(r"[a-z0-9]{12,40}")


def version_of(data):
    return hashlib.sha1(data).hexdigest()


class Chats:
    def __init__(self, folder):
        self.folder = folder
        self.lock = threading.Lock()
        # What the list says of each file, and the size and time it had then, so
        # that only files that changed are read again.
        self.known = {}

    def file(self, name):
        if not ID.fullmatch(name or ""):
            raise ApiError(400, "That is not the id of a chat")
        return self.folder / f"{name}.json"

    def list(self):
        """Newest first."""
        found = {}
        with self.lock:
            for file in self.folder.glob("*.json"):
                if not ID.fullmatch(file.stem):
                    continue
                try:
                    stat = file.stat()
                    stamp = (stat.st_mtime_ns, stat.st_size)
                    before = self.known.get(file.stem)
                    if before and before[0] == stamp:
                        found[file.stem] = before
                        continue
                    data = file.read_bytes()
                    chat = json.loads(data)
                    found[file.stem] = (stamp, {
                        "id": file.stem,
                        "title": str(chat.get("title") or "Untitled"),
                        "model": str(chat.get("model") or ""),
                        "updated": stat.st_mtime,
                        "version": version_of(data),
                    })
                except (OSError, ValueError, AttributeError):
                    continue  # Not a chat, or gone since.
            self.known = found
        return sorted((about for _, about in found.values()), key=lambda about: -about["updated"])

    def read(self, name):
        try:
            data = self.file(name).read_bytes()
            return {"chat": json.loads(data), "version": version_of(data)}
        except FileNotFoundError:
            raise ApiError(404, "That chat is no longer there") from None
        except ValueError:
            raise ApiError(500, f"{name}.json is damaged") from None

    def save(self, name, chat, version):
        """"version" is the one that was changed, or None for a new chat. If the
        file is another one by now, nothing is saved. A chat that was deleted in
        the meantime is saved again."""
        if not isinstance(chat, dict) or not isinstance(chat.get("messages"), list):
            raise ApiError(400, "That is not a chat")
        file = self.file(name)
        try:
            data = json.dumps(chat, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        except UnicodeEncodeError:
            # Half of an emoji, which a reply that is cut off can end in.
            data = json.dumps(chat, separators=(",", ":")).encode("utf-8")
        with self.lock:
            self.folder.mkdir(parents=True, exist_ok=True)
            if file.is_file() and version_of(file.read_bytes()) != version:
                raise ApiError(409, "This chat was changed on another device")
            # Written beside the file and then swapped in, so that a crash cannot
            # leave half a file.
            draft = file.with_name(f".{file.name}.saving")
            try:
                draft.write_bytes(data)
                os.replace(draft, file)
            finally:
                draft.unlink(missing_ok=True)
        return {"version": version_of(data)}

    def delete(self, name):
        with self.lock:
            self.file(name).unlink(missing_ok=True)
        return {}
