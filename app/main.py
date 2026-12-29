from __future__ import annotations

import hashlib
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.gzip import GZipMiddleware

from app.api import (
    admin,
    app_updates,
    attendance,
    auth,
    bootstrap,
    contractor_requests,
    contractors,
    emergency,
    guests,
    housing,
    notifications,
    operations,
    reports,
    requests as housing_requests,
    residents,
    search,
)
from app.core.config import settings
from app.core.idempotency import IdempotencyCache
from app.core.security import decode_token
from app.core.state import StateConflictError, counts, store
from app.services.common import ServiceError, now_iso

logger = logging.getLogger("uvicorn.error")

DIST_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"

IDEMPOTENT_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
idempotency_cache = IdempotencyCache(
    max_entries=settings.idempotency_max_entries,
    ttl_seconds=settings.idempotency_ttl_seconds,
)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        response.headers.setdefault("X-Permitted-Cross-Domain-Policies", "none")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        )
        if settings.is_production:
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response


class IdempotencyMiddleware(BaseHTTPMiddleware):
    """يعيد نفس رد الطلب عند تكراره بنفس Idempotency-Key لنفس المستخدم."""

    async def dispatch(self, request: Request, call_next):
        key = request.headers.get("Idempotency-Key", "").strip()
        if not key or request.method.upper() not in IDEMPOTENT_METHODS:
            return await call_next(request)
        authorization = request.headers.get("authorization", "")
        raw_token = authorization.removeprefix("Bearer ").strip()
        try:
            # نربط المفتاح بصاحب التوكن لا بنصه: تجديد الرمز لا يُلغي منع التكرار.
            actor = str(decode_token(raw_token).get("sub") or "")
        except Exception:
            actor = authorization
        cache_key = hashlib.sha256(
            f"{actor}|{request.method.upper()}|{request.url.path}?{request.url.query}|{key}".encode()
        ).hexdigest()
        cached = idempotency_cache.get(cache_key)
        if cached:
            status, body, media_type = cached
            return Response(content=body, status_code=status, media_type=media_type)
        response = await call_next(request)
        chunks = [chunk async for chunk in response.body_iterator]
        body = b"".join(chunks)
        media_type = response.headers.get("content-type", "application/json").split(";")[0]
        if 200 <= response.status_code < 300:
            idempotency_cache.put(cache_key, response.status_code, body, media_type)
        headers = {
            name: value
            for name, value in response.headers.items()
            if name.lower() not in {"content-length", "transfer-encoding", "content-type"}
        }
        return Response(content=body, status_code=response.status_code, headers=headers, media_type=media_type)


@asynccontextmanager
async def lifespan(_: FastAPI):
    errors = settings.runtime_errors()
    if errors:
        raise RuntimeError("إعدادات أمان غير صالحة: " + " ; ".join(errors))
    store.initialize()
    for warning in settings.runtime_warnings():
        logger.warning("SECURITY: %s", warning)
    data = store.read()
    if not data.get("users"):
        logger.error("لا يوجد مستخدمون في قاعدة البيانات — تعذّر تحميل البذرة")
    else:
        logger.info("نظام إدارة السكن جاهز — %s مستخدم، %s ساكن", len(data.get("users", [])), len(data.get("residents", [])))
    yield


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    lifespan=lifespan,
    docs_url=None if settings.is_production else "/docs",
    redoc_url=None if settings.is_production else "/redoc",
    openapi_url=None if settings.is_production else "/openapi.json",
)

app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(IdempotencyMiddleware)
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_list,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "X-Must-Change-Password"],
)


@app.exception_handler(ServiceError)
async def service_error_handler(_: Request, exc: ServiceError):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.message})


@app.exception_handler(StateConflictError)
async def state_conflict_handler(_: Request, exc: StateConflictError):
    return JSONResponse(
        status_code=409,
        content={"detail": str(exc) or "تعارض في تحديث البيانات — أعد المحاولة"},
    )


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_: Request, exc: RequestValidationError):
    first = exc.errors()[0] if exc.errors() else {}
    field = ".".join(str(part) for part in first.get("loc", []) if part not in ("body", "query"))
    message = first.get("msg", "بيانات غير صالحة")
    detail = f"حقل «{field}»: {message}" if field else message
    return JSONResponse(status_code=422, content={"detail": detail, "errors": exc.errors()})


for module in (
    auth,
    bootstrap,
    residents,
    housing,
    housing_requests,
    contractor_requests,
    contractors,
    guests,
    operations,
    reports,
    notifications,
    attendance,
    emergency,
    admin,
    search,
    app_updates,
):
    app.include_router(module.router)


@app.get("/api/health", tags=["health"])
def api_health():
    payload = {
        "ok": True,
        "status": "ok",
        "service": settings.app_name,
        "version": settings.app_version,
        "time": now_iso(),
    }
    # التفاصيل التشغيلية (العدّادات، نوع المخزن) لا تُكشف علناً في الإنتاج.
    if not settings.is_production:
        data = store.read()
        payload.update(
            {
                "environment": settings.environment,
                "counts": counts(data),
                "store": store.mode,
                "revision": store.revision,
            }
        )
    return payload


@app.get("/health", tags=["health"])
def health():
    return api_health()


@app.get("/", include_in_schema=False)
def backend_root_status():
    return {
        "ok": True,
        "status": "ok",
        "service": settings.app_name,
        "version": settings.app_version,
        "message": "Backend API is running",
        "health": "/health",
        "api": "/api",
    }

