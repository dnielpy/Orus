import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Cookie, Depends, Header, HTTPException, status
from sqlalchemy import func, select

from app.config import get_settings
from app.db import SessionDep
from app.models import AuthSession, User

SESSION_COOKIE = "orus_session"
# How long a login is refreshed for, at most once an hour
TOUCH_EVERY = timedelta(hours=1)
SCRYPT = {"n": 2**14, "r": 8, "p": 1}


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, **SCRYPT)
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, salt, digest = stored.split("$")
        candidate = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), **SCRYPT)
    except ValueError:
        return False
    return hmac.compare_digest(candidate.hex(), digest)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def create_login(session: SessionDep, user: User, label: str) -> str:
    """Starts a login and returns its token. Only the token's hash is stored."""
    token = secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    session.add(
        AuthSession(
            token_hash=token_hash(token),
            user_id=user.id,
            label=label[:128],
            created_at=now,
            last_used_at=now,
            expires_at=now + timedelta(days=get_settings().session_days),
        )
    )
    await session.commit()
    return token


def read_token(
    authorization: Annotated[str | None, Header()] = None,
    orus_session: Annotated[str | None, Cookie()] = None,
) -> str | None:
    """The launcher sends `Authorization: Bearer <token>`; the web, the httpOnly cookie."""
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip() or None
    return orus_session


TokenDep = Annotated[str | None, Depends(read_token)]


async def current_user(session: SessionDep, token: TokenDep) -> User:
    unauthorized = HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in")
    if not token:
        raise unauthorized
    login = await session.get(AuthSession, token_hash(token))
    now = datetime.now(UTC)
    if login is None or login.expires_at <= now:
        raise unauthorized
    user = await session.get(User, login.user_id)
    if user is None:
        raise unauthorized
    if now - login.last_used_at > TOUCH_EVERY:
        login.last_used_at = now
        login.expires_at = now + timedelta(days=get_settings().session_days)
        await session.commit()
    return user


UserDep = Annotated[User, Depends(current_user)]


async def find_user(session: SessionDep, username: str) -> User | None:
    return await session.scalar(
        select(User).where(func.lower(User.username) == username.strip().lower())
    )
