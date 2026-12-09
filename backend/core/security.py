from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import date, datetime, timezone
import threading
import time
from urllib.parse import urlparse

from fastapi import HTTPException, Request
from starlette.datastructures import Headers

from core.config import settings


@dataclass(frozen=True)
class ProviderConfig:
    """单次请求的模型与外部服务配置（仅驻留内存，绝不落盘或写入日志）。"""

    llm_api_key: str
    llm_base_url: str
    llm_model: str
    embedding_api_key: str
    embedding_base_url: str
    embedding_model: str
    asr_api_key: str
    asr_base_url: str
    asr_model: str
    mineru_api_key: str
    mineru_base_url: str
    using_demo_llm: bool
    using_demo_asr: bool
    using_demo_mineru: bool


def _same_host(url_a: str, url_b: str) -> bool:
    host_a = urlparse(url_a).netloc.lower()
    host_b = urlparse(url_b).netloc.lower()
    return bool(host_a and host_a == host_b)


def resolve_provider_config(headers: Headers, request_model: str = "") -> ProviderConfig:
    """解析请求头透传的自定义 Key，未传时回退至服务端演示环境变量。"""
    header_llm_key = headers.get("x-llm-api-key", "").strip()
    header_llm_url = headers.get("x-llm-base-url", "").strip()
    header_llm_model = headers.get("x-llm-model", "").strip()

    if header_llm_key:
        llm_api_key = header_llm_key
        llm_base_url = (header_llm_url or settings.llm_base_url).strip().rstrip("/")
        llm_model = (request_model or header_llm_model or settings.default_model).strip()
    else:
        # 演示模式固定使用服务端已配对的 Base URL 与默认模型，防止旧缓存请求头跨网关 401
        llm_api_key = settings.llm_api_key.strip()
        llm_base_url = settings.llm_base_url.strip().rstrip("/")
        llm_model = settings.default_model.strip()

    header_emb_key = headers.get("x-embedding-api-key", "").strip()
    header_emb_url = headers.get("x-embedding-base-url", "").strip()
    header_emb_model = headers.get("x-embedding-model", "").strip()
    emb_base_url = (header_emb_url or settings.embedding_base_url).strip().rstrip("/")
    emb_api_key = header_emb_key or settings.embedding_api_key.strip()
    if not emb_api_key and header_llm_key and _same_host(llm_base_url, emb_base_url):
        emb_api_key = header_llm_key
    emb_model = (header_emb_model or settings.embedding_model).strip()

    header_asr_key = headers.get("x-asr-api-key", "").strip()
    header_asr_url = headers.get("x-asr-base-url", "").strip()
    header_asr_model = headers.get("x-asr-model", "").strip()
    asr_base_url = (header_asr_url or settings.asr_base_url).strip().rstrip("/")
    asr_api_key = header_asr_key or settings.asr_api_key.strip()
    if not asr_api_key and header_llm_key and _same_host(llm_base_url, asr_base_url):
        asr_api_key = header_llm_key
    asr_model = (header_asr_model or settings.asr_model).strip()

    header_mineru_key = headers.get("x-mineru-api-key", "").strip()
    header_mineru_url = headers.get("x-mineru-base-url", "").strip()
    mineru_api_key = header_mineru_key or settings.mineru_api_key.strip()
    mineru_base_url = (header_mineru_url or settings.mineru_base_url).strip().rstrip("/")

    return ProviderConfig(
        llm_api_key=llm_api_key,
        llm_base_url=llm_base_url,
        llm_model=llm_model,
        embedding_api_key=emb_api_key,
        embedding_base_url=emb_base_url,
        embedding_model=emb_model,
        asr_api_key=asr_api_key,
        asr_base_url=asr_base_url,
        asr_model=asr_model,
        mineru_api_key=mineru_api_key,
        mineru_base_url=mineru_base_url,
        using_demo_llm=not bool(header_llm_key),
        using_demo_asr=not bool(header_asr_key),
        using_demo_mineru=not bool(header_mineru_key),
    )


def extract_client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").strip()
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


class DemoRateLimiter:
    """针对使用服务端默认演示 Key 的请求进行滑动窗口限流与日额度保护。"""

    def __init__(self, per_minute: int, daily_cap: int) -> None:
        self.per_minute = max(1, per_minute)
        self.daily_cap = max(1, daily_cap)
        self._lock = threading.Lock()
        self._ip_hits: dict[str, deque[float]] = defaultdict(deque)
        self._current_day: date = datetime.now(timezone.utc).date()
        self._daily_count: int = 0

    def check_and_consume(self, client_ip: str) -> None:
        now = time.monotonic()
        today = datetime.now(timezone.utc).date()

        with self._lock:
            if today != self._current_day:
                self._current_day = today
                self._daily_count = 0

            if self._daily_count >= self.daily_cap:
                raise HTTPException(
                    status_code=429,
                    detail="今日公共演示额度已用尽，请点击右上角「设置」填写您自己的 OpenAI 兼容 API Key 继续体验。",
                )

            bucket = self._ip_hits[client_ip]
            cutoff = now - 60.0
            while bucket and bucket[0] < cutoff:
                bucket.popleft()

            if len(bucket) >= self.per_minute:
                raise HTTPException(
                    status_code=429,
                    detail="演示请求过于频繁，请稍等一分钟后再试，或在「设置」中填入您自己的 API Key 解除限制。",
                )

            bucket.append(now)
            self._daily_count += 1


demo_rate_limiter = DemoRateLimiter(
    per_minute=settings.demo_rate_limit_per_minute,
    daily_cap=settings.demo_daily_request_cap,
)
