from fastapi import FastAPI

from app.routers import account, auth, library, steam, sync

app = FastAPI(title="Orus", version="2.0.0", docs_url="/api/docs", openapi_url="/api/openapi.json")
app.include_router(auth.router)
app.include_router(account.router)
app.include_router(sync.router)
app.include_router(library.router)
app.include_router(steam.router)
