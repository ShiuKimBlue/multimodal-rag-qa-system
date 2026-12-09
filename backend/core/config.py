from pathlib import Path
from typing import List
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    """应用服务端配置（仅从环境变量或 .env 读取，不做硬编码覆盖）。"""

    model_config = SettingsConfigDict(
        env_file=str(BACKEND_DIR / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # 服务基础配置
    host: str = "0.0.0.0"
    port: int = 8000
    debug: bool = False
    log_level: str = "INFO"
    allowed_origins: str = "http://localhost:5173,http://localhost:3000"
    allowed_origin_regex: str = ""

    # 默认演示 LLM 配置（OpenAI 兼容）
    llm_api_key: str = ""
    llm_base_url: str = "https://api.longcat.chat/openai"
    default_model: str = "LongCat-2.5"
    max_tokens: int = 2048
    temperature: float = 0.4

    # 默认 Embedding 配置（可选，不配置时自动降级为 BM25）
    embedding_api_key: str = ""
    embedding_base_url: str = "https://api.openai.com/v1"
    embedding_model: str = "text-embedding-3-small"

    # 默认 Qwen3-ASR 语音识别配置
    asr_api_key: str = ""
    asr_base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    asr_model: str = "qwen3-asr-flash"

    # 默认 MinerU v4 解析配置
    mineru_api_key: str = ""
    mineru_base_url: str = "https://mineru.net"

    # 可选 Qdrant Cloud 持久化配置
    qdrant_url: str = ""
    qdrant_api_key: str = ""
    qdrant_collection: str = "multimodal_rag_chunks"

    # 演示模式防刷限流
    demo_rate_limit_per_minute: int = 12
    demo_daily_request_cap: int = 200

    # LangSmith 可选链路追踪
    langsmith_tracing: bool = False
    langsmith_api_key: str = ""
    langsmith_project: str = "multimodal-rag-system"

    # 本地数据目录
    data_dir: Path = BACKEND_DIR / "data"

    @field_validator("data_dir", mode="before")
    @classmethod
    def _coerce_path(cls, value: str | Path) -> Path:
        return Path(value) if not isinstance(value, Path) else value

    @property
    def allowed_origins_list(self) -> List[str]:
        origins = [item.strip().rstrip("/") for item in self.allowed_origins.split(",") if item.strip()]
        return origins or ["http://localhost:5173"]

    @property
    def sqlite_path(self) -> Path:
        return self.data_dir / "rag_store.db"

    @property
    def qdrant_enabled(self) -> bool:
        return bool(self.qdrant_url.strip() and self.qdrant_api_key.strip())


settings = Settings()
