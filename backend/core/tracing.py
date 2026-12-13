import os
from typing import Any, Dict

from core.config import settings


def configure_langsmith_env() -> None:
    """按环境变量可选启用 LangSmith 链路追踪（不覆盖外部显式配置）。"""
    if settings.langsmith_tracing and settings.langsmith_api_key:
        os.environ.setdefault("LANGSMITH_TRACING", "true")
        os.environ.setdefault("LANGSMITH_API_KEY", settings.langsmith_api_key)
        os.environ.setdefault("LANGSMITH_PROJECT", settings.langsmith_project)


def build_run_config(
    *,
    thread_id: str,
    kb_id: str,
    model_name: str,
    demo_mode: bool,
    has_images: bool,
    has_audio: bool,
) -> Dict[str, Any]:
    """构造安全的 LangChain/LangSmith RunnableConfig（绝不写入任何 API Key 或原始二进制内容）。"""
    return {
        "run_name": "multimodal_rag_agent_chat",
        "recursion_limit": 12,
        "tags": [
            "multimodal-rag",
            "demo" if demo_mode else "custom-provider",
            f"kb:{kb_id}",
        ],
        "metadata": {
            "thread_id": thread_id or "default-thread",
            "kb_id": kb_id,
            "model": model_name,
            "demo_mode": demo_mode,
            "has_images": has_images,
            "has_audio": has_audio,
        },
    }
