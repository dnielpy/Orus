from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError

from app.config import get_settings
from app.db import SessionDep
from app.models import AuthSession, User
from app.schemas import Credentials, LoginOut, SetupOut, UserOut
from app.security import (
    SESSION_COOKIE,
    TokenDep,
    UserDep,
    create_login,
    find_user,
    hash_password,
    token_hash,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        username=user.username,
        display_name=user.username,
        avatar_file=user.avatar_file,
        skin=user.skin,
    )


async def registration_open(session: SessionDep) -> bool:
    return (await session.scalar(select(func.count()).select_from(User))) == 0


async def signed_in(session: SessionDep, user: User, body: Credentials, response: Response):
    if body.client == "launcher":
        token = await create_login(session, user, body.device_name or "Launcher")
        return LoginOut(user=user_out(user), token=token)
    token = await create_login(session, user, "web")
    settings = get_settings()
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=settings.session_days * 86400,
        httponly=True,
        secure=settings.secure_cookies,
        samesite="lax",
        path="/",
    )
    return LoginOut(user=user_out(user))


@router.get("/setup", response_model=SetupOut)
async def setup(session: SessionDep) -> SetupOut:
    """Registration is open only until the first account exists."""
    return SetupOut(open=await registration_open(session))


@router.post("/register", response_model=LoginOut, response_model_exclude_none=True)
async def register(body: Credentials, session: SessionDep, response: Response):
    if not await registration_open(session):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Registration is closed")
    if len(body.password) < 8:
        raise HTTPException(422, "Use at least 8 characters")
    user = User(
        username=body.username.strip(),
        password_hash=hash_password(body.password),
        display_name=body.username.strip(),
        skin="cinema",
    )
    session.add(user)
    try:
        await session.commit()
    except IntegrityError as error:
        await session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "That name is taken") from error
    return await signed_in(session, user, body, response)


@router.post("/login", response_model=LoginOut, response_model_exclude_none=True)
async def login(body: Credentials, session: SessionDep, response: Response):
    user = await find_user(session, body.username)
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Wrong user or password")
    return await signed_in(session, user, body, response)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(session: SessionDep, token: TokenDep, response: Response) -> None:
    if token:
        await session.execute(
            delete(AuthSession).where(AuthSession.token_hash == token_hash(token))
        )
        await session.commit()
    response.delete_cookie(SESSION_COOKIE, path="/")


@router.get("/me", response_model=UserOut)
async def me(user: UserDep) -> UserOut:
    return user_out(user)
