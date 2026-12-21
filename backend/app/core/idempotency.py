"""ذاكرة مؤقتة للطلبات المتكررة (Idempotency).

تضمن أن إعادة إرسال نفس الإجراء — مثلاً بعد انقطاع شبكة أثناء المزامنة —
لا تنشئ سجلاً مكرراً: يُحفظ رد الطلب الأول ويُعاد نفسه للطلبات اللاحقة التي
تحمل نفس مفتاح Idempotency-Key وصلاحية المستخدم.

الذاكرة داخل العملية الواحدة (تُمحى عند إعادة التشغيل) وهي كافية لأن المخزن
نفسه يعمل بنسخة خادم واحدة، وأي تكرار بعد إعادة التشغيل نادر ومقبول.
"""

from __future__ import annotations

import threading
import time
from collections import OrderedDict


class IdempotencyCache:
    def __init__(self, max_entries: int = 2000, ttl_seconds: int = 86400) -> None:
        self.max_entries = max(1, int(max_entries))
        self.ttl_seconds = max(60, int(ttl_seconds))
        self._items: OrderedDict[str, tuple[float, int, bytes, str]] = OrderedDict()
        self._lock = threading.Lock()

    def _prune_locked(self, now: float) -> None:
        expired = [key for key, (at, *_rest) in self._items.items() if now - at > self.ttl_seconds]
        for key in expired:
            self._items.pop(key, None)
        while len(self._items) > self.max_entries:
            self._items.popitem(last=False)

    def get(self, key: str) -> tuple[int, bytes, str] | None:
        now = time.monotonic()
        with self._lock:
            item = self._items.get(key)
            if not item:
                return None
            at, status, body, media_type = item
            if now - at > self.ttl_seconds:
                self._items.pop(key, None)
                return None
            self._items.move_to_end(key)
            return status, body, media_type

    def put(self, key: str, status: int, body: bytes, media_type: str) -> None:
        now = time.monotonic()
        with self._lock:
            self._items[key] = (now, status, body, media_type)
            self._items.move_to_end(key)
            self._prune_locked(now)
