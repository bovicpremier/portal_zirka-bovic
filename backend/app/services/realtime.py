"""In-process WebSocket hub for live notifications.

Notifications are queued on the SQLAlchemy session and pushed only *after* the
transaction commits, so clients never see events for rolled-back changes.
For multi-instance deployments, swap ``_deliver`` for a Redis pub/sub fan-out.
"""
from __future__ import annotations

import asyncio
import json
from collections import defaultdict

from fastapi import WebSocket
from sqlalchemy import event
from sqlalchemy.orm import Session


class Hub:
    def __init__(self) -> None:
        self.connections: dict[int, set[WebSocket]] = defaultdict(set)
        self.loop: asyncio.AbstractEventLoop | None = None

    async def connect(self, user_id: int, ws: WebSocket) -> None:
        await ws.accept()
        self.loop = asyncio.get_running_loop()
        self.connections[user_id].add(ws)

    def disconnect(self, user_id: int, ws: WebSocket) -> None:
        self.connections[user_id].discard(ws)

    async def _send(self, user_id: int, payload: str) -> None:
        for ws in list(self.connections.get(user_id, ())):
            try:
                await ws.send_text(payload)
            except Exception:
                self.disconnect(user_id, ws)

    def push(self, user_id: int, message: dict) -> None:
        if not self.loop or not self.connections.get(user_id):
            return
        payload = json.dumps(message, default=str)
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is self.loop:
            self.loop.create_task(self._send(user_id, payload))
        else:
            asyncio.run_coroutine_threadsafe(self._send(user_id, payload), self.loop)


hub = Hub()


def queue_push(db: Session, user_id: int, message: dict) -> None:
    db.info.setdefault("pending_push", []).append((user_id, message))


@event.listens_for(Session, "after_commit")
def _flush_pushes(session: Session) -> None:
    pending = session.info.pop("pending_push", None)
    for user_id, message in pending or ():
        hub.push(user_id, message)


@event.listens_for(Session, "after_rollback")
def _drop_pushes(session: Session) -> None:
    session.info.pop("pending_push", None)
