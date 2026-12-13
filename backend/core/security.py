from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import date, datetime, timezone
import ipaddress
import socket
import threading
import time
from urllib.parse import urlparse

from fastapi import HTTPException, Request
from starlette.datastructures import Headers

from core.config import settings


_BLOCKED_METADATA_HOSTS = {
    "metadata.google.internal",
    "metadata",
    "169.254.169.254",
    "100.100.100.200",
}
_BLOCKED_HOST_SUFFIXES = (".internal", ".localhost", ".local", ".nip.io", ".sslip.io", ".xip.io")
_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")


def _parse_ip_literal(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        pass
    try:
        # 拦截十进制整数、八进制、十六进制及简写形式 IPv4（如 2130706433 / 0x7f000001 / 127.1）
        packed = socket.inet_aton(host)
        return ipaddress.ip_address(socket.inet_ntoa(packed))
    except OSError:
        return None


def _validate_ip_address(
    ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address, label: str
) -> None:
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped:
        ip_obj = ip_obj.ipv4_mapped

    if (
        ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_unspecified
        or ip_obj.is_reserved
        or ip_obj in _CGNAT_NET
    ):
        raise ValueError(f"{label}包含受限的网络地址")

    if not settings.debug and not ip_obj.is_global:
        raise ValueError(f"{label}不允许指向内网、保留或本机回环地址")


def validate_external_url(url: str, label: str = "接口地址") -> str:
    """校验外部 HTTP(S) 服务地址，拦截非 HTTP 协议、非常规 IP 写法、DNS 指向内网及元数据 SSRF 目标。"""
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"} or not parsed.netloc or not parsed.hostname:
        raise ValueError(f"{label}格式无效，仅支持标准 http/https 地址")
    if parsed.username or parsed.password:
        raise ValueError(f"{label}不允许包含内嵌用户名或密码")

    host = parsed.hostname.strip().lower().rstrip(".")
    if host in _BLOCKED_METADATA_HOSTS or host.endswith(".internal"):
        raise ValueError(f"{label}包含受限的内部主机地址")

    ip_obj = _parse_ip_literal(host)
    if ip_obj is not None:
        _validate_ip_address(ip_obj, label)
        return cleaned

    if not settings.debug and (host == "localhost" or host.endswith(_BLOCKED_HOST_SUFFIXES)):
        raise ValueError(f"{label}不允许指向本机或局域网解析域名")

    # 若运行环境 DNS 可解析该域名，提前校验解析结果 IP 不可指向非公网/元数据网段；离线单测解析失败则放行占位域名
    try:
        addr_infos = socket.getaddrinfo(host, None)
    except OSError:
        addr_infos = []

    for info in addr_infos:
        resolved_str = info[4][0].split("%", 1)[0]
        resolved_ip = _parse_ip_literal(resolved_str)
        if resolved_ip is not None:
            _validate_ip_address(resolved_ip, label)

    return cleaned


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
    using_demo_embedding: bool
    using_demo_asr: bool
    using_demo_mineru: bool


def _same_host(url_a: str, url_b: str) -> bool:
    parsed_a = urlparse(url_a)
    parsed_b = urlparse(url_b)
    host_a = parsed_a.netloc.lower()
    host_b = parsed_b.netloc.lower()
    return bool(
        host_a
        and host_a == host_b
        and parsed_a.scheme.lower() in {"http", "https"}
        and parsed_b.scheme.lower() == parsed_a.scheme.lower()
    )


def _validate_header_url(url: str, label: str) -> str:
    try:
        return validate_external_url(url, label=label).rstrip("/")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def resolve_provider_config(headers: Headers, request_model: str = "") -> ProviderConfig:
    """解析请求头透传的自定义 Key，未传时锁定服务端配对网关与默认模型以防密钥外泄。"""
    header_llm_key = headers.get("x-llm-api-key", "").strip()
    header_llm_url = headers.get("x-llm-base-url", "").strip()
    header_llm_model = headers.get("x-llm-model", "").strip()

    if header_llm_key:
        llm_api_key = header_llm_key
        llm_base_url = (
            _validate_header_url(header_llm_url, "LLM Base URL")
            if header_llm_url
            else settings.llm_base_url.strip().rstrip("/")
        )
        llm_model = (request_model or header_llm_model or settings.default_model).strip()
    else:
        # 演示模式固定使用服务端已配对的 Base URL 与默认模型，防止旧缓存请求头跨网关 401 或密钥外泄
        llm_api_key = settings.llm_api_key.strip()
        llm_base_url = settings.llm_base_url.strip().rstrip("/")
        llm_model = settings.default_model.strip()

    header_emb_key = headers.get("x-embedding-api-key", "").strip()
    header_emb_url = headers.get("x-embedding-base-url", "").strip()
    header_emb_model = headers.get("x-embedding-model", "").strip()
    candidate_emb_url = header_emb_url.rstrip("/") if header_emb_url else settings.embedding_base_url.strip().rstrip("/")
    inherits_emb_key = bool(not header_emb_key and header_llm_key and _same_host(llm_base_url, candidate_emb_url))
    using_demo_embedding = not bool(header_emb_key or inherits_emb_key)
    if using_demo_embedding:
        emb_base_url = settings.embedding_base_url.strip().rstrip("/")
        emb_api_key = settings.embedding_api_key.strip()
        emb_model = settings.embedding_model.strip()
    else:
        emb_base_url = _validate_header_url(header_emb_url, "Embedding Base URL") if header_emb_url else candidate_emb_url
        emb_api_key = header_emb_key or header_llm_key
        emb_model = (header_emb_model or settings.embedding_model).strip()

    header_asr_key = headers.get("x-asr-api-key", "").strip()
    header_asr_url = headers.get("x-asr-base-url", "").strip()
    header_asr_model = headers.get("x-asr-model", "").strip()
    candidate_asr_url = header_asr_url.rstrip("/") if header_asr_url else settings.asr_base_url.strip().rstrip("/")
    inherits_asr_key = bool(not header_asr_key and header_llm_key and _same_host(llm_base_url, candidate_asr_url))
    using_demo_asr = not bool(header_asr_key or inherits_asr_key)
    if using_demo_asr:
        asr_base_url = settings.asr_base_url.strip().rstrip("/")
        asr_api_key = settings.asr_api_key.strip()
        asr_model = settings.asr_model.strip()
    else:
        asr_base_url = _validate_header_url(header_asr_url, "ASR Base URL") if header_asr_url else candidate_asr_url
        asr_api_key = header_asr_key or header_llm_key
        asr_model = (header_asr_model or settings.asr_model).strip()

    header_mineru_key = headers.get("x-mineru-api-key", "").strip()
    header_mineru_url = headers.get("x-mineru-base-url", "").strip()
    using_demo_mineru = not bool(header_mineru_key)
    if using_demo_mineru:
        mineru_api_key = settings.mineru_api_key.strip()
        mineru_base_url = settings.mineru_base_url.strip().rstrip("/")
    else:
        mineru_api_key = header_mineru_key
        mineru_base_url = (
            _validate_header_url(header_mineru_url, "MinerU Base URL")
            if header_mineru_url
            else settings.mineru_base_url.strip().rstrip("/")
        )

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
        using_demo_embedding=using_demo_embedding,
        using_demo_asr=using_demo_asr,
        using_demo_mineru=using_demo_mineru,
    )


def extract_client_ip(request: Request) -> str:
    # 反向代理场景（Render/Cloudflare）在 X-Forwarded-For 右侧追加真实客户端 IP，优先取最右侧非空节点防伪造
    forwarded = request.headers.get("x-forwarded-for", "").strip()
    if forwarded:
        hops = [item.strip() for item in forwarded.split(",") if item.strip()]
        if hops:
            return hops[-1]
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

    def _prune_stale_buckets(self, cutoff: float) -> None:
        stale_ips = [ip for ip, dq in self._ip_hits.items() if not dq or dq[-1] < cutoff]
        for ip in stale_ips:
            del self._ip_hits[ip]

    def check_and_consume(self, client_ip: str) -> None:
        now = time.monotonic()
        today = datetime.now(timezone.utc).date()

        with self._lock:
            if today != self._current_day:
                self._current_day = today
                self._daily_count = 0
                self._ip_hits.clear()

            if self._daily_count >= self.daily_cap:
                raise HTTPException(
                    status_code=429,
                    detail="今日公共演示额度已用尽，请点击右上角「设置」填写您自己的 OpenAI 兼容 API Key 继续体验。",
                )

            cutoff = now - 60.0
            if len(self._ip_hits) > 1000:
                self._prune_stale_buckets(cutoff)

            bucket = self._ip_hits[client_ip]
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
