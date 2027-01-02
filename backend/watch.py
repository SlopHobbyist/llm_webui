"""Notices that the page is gone while a reply is being written for it."""

import select
import socket
import threading


def hang_up_with(client, connection):
    """Closes "connection", a socket, as soon as "client", the page's, is closed, so
    that what is at the other end stops writing. Returns what ends the watching."""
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
                connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            return

    threading.Thread(target=watch, daemon=True).start()
    return over.set
