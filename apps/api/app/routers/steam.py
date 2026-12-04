"""The Steam cache's engine, behind the account.

The browser and the launcher never see the engine's token.
"""

import httpx
from fastapi import APIRouter, HTTPException, Request, Response, status

from app.config import get_settings
from app.security import UserDep

router = APIRouter(prefix="/api/steam", tags=["steam"])
TIMEOUT = httpx.Timeout(30.0, connect=5.0)


@router.api_route("/{path:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def engine(path: str, request: Request, _: UserDep) -> Response:
    settings = get_settings()
    headers = {"Content-Type": request.headers.get("content-type", "application/json")}
    if settings.engine_token:
        headers["X-Engine-Token"] = settings.engine_token
    url = f"{settings.engine_url.rstrip('/')}/{path}"
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            answer = await client.request(
                request.method,
                url,
                params=request.query_params,
                content=await request.body(),
                headers=headers,
            )
    except httpx.HTTPError as error:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, "The Steam cache is not answering"
        ) from error
    return Response(
        content=answer.content,
        status_code=answer.status_code,
        media_type=answer.headers.get("content-type", "application/json"),
    )
