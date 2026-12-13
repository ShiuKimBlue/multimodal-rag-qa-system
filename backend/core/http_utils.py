import inspect
import json
from typing import Any

import httpx


async def close_async_clients(*clients: Any) -> None:
    """安全关闭 AsyncOpenAI / httpx.AsyncClient 等异步资源，兼容测试 Mock 对象。"""
    for client in clients:
        if client is None:
            continue
        for method_name in ("aclose", "close"):
            fn = getattr(client, method_name, None)
            if callable(fn):
                res = fn()
                if inspect.isawaitable(res):
                    await res
                break


def parse_json_response(response: Any, service_label: str) -> Any:
    """安全解析上游 JSON 响应，防止 HTML/纯文本网关异常被当作客户端 ValueError 返回 400。"""
    try:
        return response.json()
    except (json.JSONDecodeError, ValueError, TypeError) as exc:
        status = getattr(response, "status_code", "未知")
        raise RuntimeError(
            f"{service_label} 返回非 JSON 响应 (HTTP {status})，请检查网关地址或稍后重试。"
        ) from exc


async def download_bytes_with_limit(
    client: Any, url: str, max_bytes: int, label: str
) -> bytes:
    """流式下载远端响应并强制限制字节上限；兼容无 .stream 方法的测试 Mock 客户端。"""
    if hasattr(client, "stream") and callable(client.stream):
        async with client.stream("GET", url, follow_redirects=False) as resp:
            if resp.status_code != 200:
                raise RuntimeError(f"下载{label}失败 (HTTP {resp.status_code})")
            content_len = resp.headers.get("content-length") if getattr(resp, "headers", None) else None
            if content_len and content_len.isdigit() and int(content_len) > max_bytes:
                raise ValueError(f"{label}体积超过安全上限。")

            buf = bytearray()
            async for chunk in resp.aiter_bytes(65536):
                if len(buf) + len(chunk) > max_bytes:
                    raise ValueError(f"{label}体积超过安全上限。")
                buf.extend(chunk)
            return bytes(buf)

    resp = await client.get(url, follow_redirects=False)
    if resp.status_code != 200:
        raise RuntimeError(f"下载{label}失败 (HTTP {resp.status_code})")
    content = getattr(resp, "content", None)
    if isinstance(content, (bytes, bytearray)):
        if len(content) > max_bytes:
            raise ValueError(f"{label}体积超过安全上限。")
        return bytes(content)
    text = getattr(resp, "text", None)
    if isinstance(text, str):
        encoded = text.encode("utf-8")
        if len(encoded) > max_bytes:
            raise ValueError(f"{label}体积超过安全上限。")
        return encoded
    data = parse_json_response(resp, label)
    return json.dumps(data, ensure_ascii=False).encode("utf-8")


def build_no_redirect_http_client(timeout: float) -> httpx.AsyncClient:
    """构造禁用 3xx 重定向的 httpx 异步客户端，防止 SDK 跟随重定向触发内网 SSRF。"""
    return httpx.AsyncClient(timeout=timeout, follow_redirects=False)
