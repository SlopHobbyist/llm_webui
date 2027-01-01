class ApiError(Exception):
    """Something to tell the page, with the HTTP status to send."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
