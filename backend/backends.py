"""What runs the models: LM Studio or Strata. One of them is in use at a time, which
is for the visitor to pick. Each has the same methods, and knows its own models by
their keys and ids."""

import json
import threading

from errors import ApiError


class Backends:
    def __init__(self, lmstudio, strata, file):
        """"file" is where the pick is kept for the next start."""
        self.lmstudio = lmstudio
        self.strata = strata
        self.all = [lmstudio, strata]
        self.file = file
        # The one in use. None until there is a pick.
        self.used = None
        # Two loads at once could each find that the model is not loaded yet.
        self.loading = threading.Lock()

    def of(self, key):
        """The one that has a model, by its key or by the id of a loaded one."""
        if not isinstance(key, str):
            raise ApiError(400, "The request makes no sense")
        return self.strata if self.strata.owns(key) else self.lmstudio

    def pick(self, name, keep=True):
        """Puts one in use, by its id."""
        backend = next((backend for backend in self.all if backend.id == name), None)
        if not backend:
            raise ApiError(400, "There is no such backend")
        if not backend.is_there():
            raise ApiError(400, f"{backend.name} is not installed on the computer that runs backend/server.py")
        if keep:
            self.file.write_text(json.dumps({"backend": name}), encoding="utf-8")
        self.used = backend
        return {}

    def pick_last(self):
        """Puts the one in use that was picked on the page before, if any."""
        try:
            self.pick(json.loads(self.file.read_text(encoding="utf-8"))["backend"], keep=False)
        except (OSError, ValueError, KeyError, TypeError, ApiError):
            pass  # The page asks for a pick then.

    def models(self):
        """Returns the one in use, its models, and what went wrong if it did not answer."""
        used = self.used
        try:
            return used, used.models() if used else [], None
        except ApiError as error:
            return used, [], str(error)

    def load(self, key, settings, alone=True, again=False, trusted=False):
        """Returns the id that a loaded model goes by. One that is loaded already
        stays as it is, unless "again" is set. What "settings" leaves out is as the
        backend has it for the model. "alone" unloads all other models first, of the
        other backend too, since they share the GPU."""
        mine = self.of(key)
        if mine is not self.used:
            raise ApiError(400, f"{mine.name} is not in use. It can be picked in the Settings tab")
        mine.check_load(settings, trusted)
        with self.loading:
            models = mine.models()
            model = next((model for model in models if model["key"] == key), None)
            if not model:
                raise ApiError(404, f"{mine.name} no longer has {model_name(key)}")
            if model["loaded"] and not again:
                return {"id": model["loaded"][0]["id"]}
            mine.prepare(key, settings)
            if alone:
                for backend in self.all:
                    if backend is not mine:
                        try:
                            models += backend.models()
                        except ApiError:
                            pass  # Without an answer, it has none to unload.
            for other in models:
                if other is model or alone:
                    for instance in other["loaded"]:
                        self.of(instance["id"]).unload(instance["id"])
            return mine.load(key, settings)


def model_name(key):
    return key.partition(":")[2] or key
