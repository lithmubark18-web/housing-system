from __future__ import annotations

import threading
import time

from fastapi import HTTPException


class RateLimiter:
    """In-memory sliding-window rate limiter (single-process deployments)."""

    def __init__(self, max_hits: int, window_seconds: int):
        self.max_hits = max_hits
        self.window_seconds = window_seconds
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _prune_locked(self, now: float) -> None:
        # منع تضخم الذاكرة: حذف المفاتيح التي انتهت نافذتها.
        if len(self._hits) < 2000:
            return
        stale = [
            key for key, hits in self._hits.items()
            if not hits or now - hits[-1] >= self.window_seconds
        ]
        for key in stale:
            self._hits.pop(key, None)

    def check(self, key: str) -> bool:
        now = time.monotonic()
        with self._lock:
            bucket = [t for t in self._hits.get(key, []) if now - t < self.window_seconds]
            self._hits[key] = bucket
            self._prune_locked(now)
            return len(bucket) < self.max_hits

    def record(self, key: str) -> None:
        with self._lock:
            self._hits.setdefault(key, []).append(time.monotonic())

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._hits.clear()


def enforce(limiter: RateLimiter, key: str) -> None:
    if not limiter.check(key):
        limiter.record(key)
        raise HTTPException(
            status_code=429,
            detail="محاولات كثيرة جداً — يرجى الانتظار ثم إعادة المحاولة",
            headers={"Retry-After": str(limiter.window_seconds)},
        )


login_user_limiter = RateLimiter(max_hits=10, window_seconds=300)
login_ip_limiter = RateLimiter(max_hits=80, window_seconds=300)
refresh_limiter = RateLimiter(max_hits=60, window_seconds=60)
