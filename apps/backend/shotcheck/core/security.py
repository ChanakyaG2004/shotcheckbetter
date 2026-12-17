import secrets
from collections.abc import Awaitable, Callable

from fastapi import Request, Response
from fastapi.responses import JSONResponse

from shotcheck.core.config import Settings


def local_access_guard(settings: Settings) -> Callable:
    async def guard(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        origin = request.headers.get("origin")
        if origin and origin not in settings.allowed_origins:
            return JSONResponse({"detail": "Origin not allowed."}, status_code=403)
        if request.method != "OPTIONS" and settings.api_token:
            expected = f"Bearer {settings.api_token}"
            if not secrets.compare_digest(request.headers.get("authorization", ""), expected):
                return JSONResponse(
                    {"detail": "Local application token required."}, status_code=401
                )
        return await call_next(request)

    return guard
