"""All that runs models, as one: LM Studio and Strata. Each has the same methods, and
knows its own models by their keys and ids."""

import threading
from concurrent.futures import ThreadPoolExecutor

from errors import ApiError


class Backends:
    def __init__(self, lmstudio, strata):
        self.lmstudio = lmstudio
        self.strata = strata
        self.all = [lmstudio, strata]
        # Two loads at once could each find that the model is not loaded yet.
        self.loading = threading.Lock()

    def of(self, key):
        """The one that has a model, by its key or by the id of a loaded one."""
        if not isinstance(key, str):
            raise ApiError(400, "The request makes no sense")
        return self.strata if self.strata.owns(key) else self.lmstudio

    def models(self):
        """Returns the models, and what went wrong with those that did not answer."""
        def ask(backend):
            try:
                return backend.models(), None
            except ApiError as error:
                return [], str(error)

        # One that does not answer takes a while to find out about.
        with ThreadPoolExecutor(len(self.all)) as pool:
            answers = list(pool.map(ask, self.all))
        return [model for models, _ in answers for model in models], [error for _, error in answers if error]

    def load(self, key, settings, alone=True, again=False, trusted=False):
        """Returns the id that a loaded model goes by. One that is loaded already
        stays as it is, unless "again" is set. What "settings" leaves out is as the
        backend has it for the model. "alone" unloads all other models first, of the
        other backend too, since they share the GPU."""
        mine = self.of(key)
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
