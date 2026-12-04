from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://orus:orus@localhost:5452/orus"
    # Covers, banners, logos, icons and profile photos the launchers upload
    media_root: Path = Path("./media")
    # The Steam cache's engine, on the host (systemd --user orus-engine)
    engine_url: str = "http://host.docker.internal:3031"
    engine_token: str = ""
    # The cache's IP on the network: the launcher writes it in the Windows hosts file
    lancache_ip: str = "192.168.20.197"
    lancache_host: str = "lancache.steamcontent.com"
    session_days: int = 365
    # Set when the web is served over https, so the session cookie is only sent over it
    secure_cookies: bool = False


@lru_cache
def get_settings() -> Settings:
    return Settings()
