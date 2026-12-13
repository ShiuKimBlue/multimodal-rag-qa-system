import re
from typing import Any, AsyncGenerator, Awaitable, Callable, Dict, List, Tuple

import httpx
from langchain.agents import create_agent
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage, HumanMessage
from langchain_core.tools import tool
from langchain_openai import ChatOpenAI
from loguru import logger
import openai

from core.config import settings
from core.http_utils import build_no_redirect_http_client, close_async_clients
from core.security import ProviderConfig
from core.tracing import build_run_config
from services.rag_store import rag_store


SYSTEM_PROMPT = """你是一个严谨、专业的多模态 RAG 智能问答助手。

核心工作准则：
1. 当用户提问涉及知识库文档、政府政策条款、电梯技术参数、工程方案或报价测算时，你必须先调用 `retrieve_knowledge` 工具检索相关知识片段，再基于检索结果回答。
2. 引用格式要求（严格遵守）：
   - 依据 `retrieve_knowledge` 返回的编号片段回答时，必须在对应句末或论点处紧跟 `[1]`、`[2]` 等引用角标。
   - 仅引用本次工具实际返回过的编号，严禁凭空编造引用编号或页码。
   - 不要在回答末尾手动重复列出“参考来源清单”，系统会自动根据你的 `[n]` 角标生成交互式溯源抽屉。
3. 当用户附带图片或语音转写文本（含多说话人分离转写记录）时：
   - 结合图片可见内容、语音转写文字与知识库检索结果联合分析作答。
   - 当用户要求整理会议纪要、总结对话或针对特定说话人观点提问时，严格依据转写中的说话人角色、时间轴与原文内容作答，切勿张冠李戴；若同时涉及知识库规范、政策或报价核对，必须调用 `retrieve_knowledge` 对照并标注 `[n]` 角标。
   - 若知识库中未检索到相关信息，必须明确说明“当前知识库未收录该依据”，切勿臆测参数。"""


class _CitationStreamNormalizer:
    """将模型输出中的 [n] 按首次有效引用顺序连续重排为 [1], [2], [3]...（兼容流式分片与代码块）。"""

    def __init__(self, retrieved_chunks: List[Dict[str, Any]]) -> None:
        self.retrieved_chunks = retrieved_chunks
        self.mapping: Dict[int, int] = {}
        self.buffer: str = ""
        self.in_fenced_code: bool = False

    def _map_citation(self, orig_num: int) -> int | None:
        if orig_num < 1 or orig_num > len(self.retrieved_chunks):
            return None
        if orig_num not in self.mapping:
            self.mapping[orig_num] = len(self.mapping) + 1
        return self.mapping[orig_num]

    def feed(self, delta: str, *, flush: bool = False) -> str:
        text = self.buffer + (delta or "")
        self.buffer = ""
        out: List[str] = []
        i = 0
        n = len(text)

        while i < n:
            if self.in_fenced_code:
                fence_idx = text.find("```", i)
                if fence_idx != -1:
                    out.append(text[i : fence_idx + 3])
                    self.in_fenced_code = False
                    i = fence_idx + 3
                    continue
                if not flush and text.endswith(("``", "`")):
                    hold = 2 if text.endswith("``") else 1
                    out.append(text[i : n - hold])
                    self.buffer = text[n - hold :]
                else:
                    out.append(text[i:])
                break

            fence_idx = text.find("```", i)
            bracket_idx = text.find("[", i)

            if fence_idx != -1 and (bracket_idx == -1 or fence_idx < bracket_idx):
                out.append(text[i : fence_idx + 3])
                self.in_fenced_code = True
                i = fence_idx + 3
                continue

            if bracket_idx == -1:
                if not flush and text.endswith(("``", "`")):
                    hold = 2 if text.endswith("``") else 1
                    if n - hold >= i:
                        out.append(text[i : n - hold])
                        self.buffer = text[n - hold :]
                    else:
                        self.buffer = text[i:]
                else:
                    out.append(text[i:])
                break

            if bracket_idx > i:
                out.append(text[i:bracket_idx])

            j = bracket_idx + 1
            while j < n and text[j].isdigit():
                j += 1

            if j == n:
                if not flush:
                    self.buffer = text[bracket_idx:]
                else:
                    out.append(text[bracket_idx:])
                break

            if text[j] == "]" and j > bracket_idx + 1:
                after = j + 1
                if after == n and not flush:
                    self.buffer = text[bracket_idx:]
                    break
                orig_num = int(text[bracket_idx + 1 : j])
                is_markdown_link = after < n and text[after] == "("
                mapped = None if is_markdown_link else self._map_citation(orig_num)
                out.append(f"[{mapped}]" if mapped is not None else text[bracket_idx : j + 1])
                i = j + 1
                continue

            out.append("[")
            i = bracket_idx + 1

        return "".join(out)

    def flush(self) -> str:
        return self.feed("", flush=True)

    def build_references(self) -> List[Dict[str, Any]]:
        references: List[Dict[str, Any]] = []
        for orig_num, seq_num in self.mapping.items():
            chunk = self.retrieved_chunks[orig_num - 1]
            references.append(
                {
                    "id": seq_num,
                    "text": chunk["text"],
                    "source": chunk["source"],
                    "page": chunk["page"],
                    "chunk_id": chunk["chunk_id"],
                    "score": chunk.get("score", 0.0),
                    "parser": chunk.get("parser", "pymupdf"),
                    "source_info": chunk["source_info"],
                }
            )
        return references


def normalize_citations_and_references(
    content: str, retrieved_chunks: List[Dict[str, Any]]
) -> Tuple[str, List[Dict[str, Any]]]:
    """重排回答中的引用角标为连续 [1]..[k]，并生成对应的去重溯源列表。"""
    if not content or not retrieved_chunks:
        return content, []
    normalizer = _CitationStreamNormalizer(retrieved_chunks)
    normalized = normalizer.feed(content, flush=True)
    return normalized, normalizer.build_references()


def extract_references_from_content(
    content: str, retrieved_chunks: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    """按首次出现顺序提取有效引用并连续编号为 1..k。"""
    _, references = normalize_citations_and_references(content, retrieved_chunks)
    return references


def _extract_chunk_text(chunk_content: Any) -> str:
    if isinstance(chunk_content, str):
        return chunk_content
    if isinstance(chunk_content, list):
        pieces: list[str] = []
        for item in chunk_content:
            if isinstance(item, dict) and item.get("type") == "text" and item.get("text"):
                pieces.append(str(item["text"]))
        return "".join(pieces)
    return ""


def _build_human_message(
    text: str,
    images: List[str] | None = None,
    audios: List[Dict[str, str]] | None = None,
    *,
    include_images: bool = True,
) -> HumanMessage:
    blocks: List[Dict[str, Any]] = []
    clean_text = (text or "").strip()
    if clean_text:
        blocks.append({"type": "text", "text": clean_text})

    for item in audios or []:
        transcript = (item.get("transcription") or "").strip()
        fname = item.get("filename") or "音频"
        if transcript:
            blocks.append({"type": "text", "text": f"[语音转写 - {fname}] {transcript}"})

    valid_images = [img for img in (images or []) if isinstance(img, str) and img.startswith("data:image")]
    if valid_images:
        if include_images:
            for data_url in valid_images:
                blocks.append({"type": "image_url", "image_url": {"url": data_url}})
        else:
            blocks.append({"type": "text", "text": f"[历史图片附件 × {len(valid_images)}]"})

    if len(blocks) == 1 and blocks[0]["type"] == "text":
        return HumanMessage(content=blocks[0]["text"])
    if not blocks:
        return HumanMessage(content="请分析我上传的内容。")
    return HumanMessage(content=blocks)


def build_langchain_messages(
    history: List[Dict[str, Any]],
    current_message: str,
    images: List[str] | None = None,
    audios: List[Dict[str, str]] | None = None,
) -> List[BaseMessage]:
    # 仅保留最近 2 条历史用户消息的原图，避免多轮对话触发网关 413 体积超限
    user_indices = [idx for idx, item in enumerate(history) if item.get("role") == "user"]
    keep_image_indices = set(user_indices[-2:])

    messages: List[BaseMessage] = []
    for idx, item in enumerate(history):
        role = item.get("role")
        if role == "user":
            messages.append(
                _build_human_message(
                    text=item.get("content", ""),
                    images=item.get("images"),
                    audios=item.get("audio_transcriptions"),
                    include_images=idx in keep_image_indices,
                )
            )
        elif role == "assistant":
            text = (item.get("content") or "").strip()
            if text:
                messages.append(AIMessage(content=text))

    messages.append(
        _build_human_message(
            text=current_message,
            images=images,
            audios=audios,
            include_images=True,
        )
    )
    return messages


def _format_friendly_llm_error(exc: Exception, model_name: str, has_images: bool) -> str:
    if isinstance(exc, (TimeoutError, httpx.TimeoutException, openai.APITimeoutError)):
        return "模型服务响应超时，请稍后重试或切换其他模型。"
    status = getattr(exc, "status_code", None)
    msg = str(exc)
    lower = msg.lower()
    if has_images and any(k in lower for k in ("image_url", "multimodal", "vision", "unknown variant")):
        return f"当前模型 ({model_name}) 不支持图片输入，请在「设置」或顶栏切换为支持视觉的模型（如 deepseek-flash / LongCat-2.5 / gpt-4o）。"
    if (
        status in (401, 403)
        or re.search(r"\b(?:401|403)\b", lower)
        or "unauthorized" in lower
        or "authentication" in lower
        or "api key" in lower
    ):
        return "API Key 认证失败，请检查「设置」中的 API Key 与 Base URL 是否匹配。"
    if status == 429 or re.search(r"\b429\b", lower) or "rate limit" in lower:
        return "上游模型接口触发限流，请稍后再试或切换其他模型。"
    if isinstance(exc, openai.APIStatusError):
        return f"上游模型网关返回异常 (HTTP {status or '未知'})，请检查模型 ID 或接口配置。"
    return "模型调用失败，请检查模型配置、网络连接或稍后重试。"


async def stream_rag_agent_response(
    *,
    message: str,
    images: List[str],
    audio_transcriptions: List[Dict[str, str]],
    history: List[Dict[str, Any]],
    kb_id: str,
    top_k: int,
    thread_id: str,
    provider: ProviderConfig,
    is_disconnected: Callable[[], Awaitable[bool]],
) -> AsyncGenerator[Dict[str, Any], None]:
    """基于 LangChain create_agent 编排持久 RAG 工具检索与 SSE 流式生成。"""
    if not provider.llm_api_key:
        yield {
            "type": "error",
            "error": "服务端未配置默认演示 LLM_API_KEY，请点击右上角「设置」填入您自己的 OpenAI 兼容 API Key（支持 DeepSeek / 美团 LongCat / OpenAI / 中转站）。",
        }
        return

    retrieved_chunks: List[Dict[str, Any]] = []
    seen_chunk_keys: set[str] = set()

    @tool
    async def retrieve_knowledge(query: str) -> str:
        """从当前选定的持久化知识库中检索与问题最相关的政策、规范或方案文档片段。"""
        hits = await rag_store.search(
            kb_id=kb_id,
            query=query,
            top_k=top_k,
            provider=provider,
        )
        if not hits:
            return "当前知识库为空或未检索到相关内容。"

        formatted_blocks: List[str] = []
        for hit in hits:
            key = hit["chunk_key"]
            if key not in seen_chunk_keys:
                seen_chunk_keys.add(key)
                retrieved_chunks.append(hit)
                ref_idx = len(retrieved_chunks)
            else:
                ref_idx = next(
                    (i + 1 for i, c in enumerate(retrieved_chunks) if c["chunk_key"] == key),
                    len(retrieved_chunks),
                )
            formatted_blocks.append(
                f"[{ref_idx}] 来源: {hit['source']} (第 {hit['page']} 页)\n{hit['text']}"
            )
        return "\n\n---\n\n".join(formatted_blocks)

    yield {"type": "status", "stage": "thinking", "message": "Agent 正在分析问题并按需检索知识库..."}

    http_async_client = build_no_redirect_http_client(60.0)
    history_user_msgs = [item for item in history if item.get("role") == "user"][-2:]
    has_any_images = bool(images) or any(bool(item.get("images")) for item in history_user_msgs)

    try:
        chat_model = ChatOpenAI(
            model=provider.llm_model,
            api_key=provider.llm_api_key,
            base_url=provider.llm_base_url,
            temperature=settings.temperature,
            max_tokens=settings.max_tokens,
            streaming=True,
            timeout=60.0,
            max_retries=1,
            http_async_client=http_async_client,
        )

        agent = create_agent(
            model=chat_model,
            tools=[retrieve_knowledge],
            system_prompt=SYSTEM_PROMPT,
        )

        lc_messages = build_langchain_messages(
            history=history,
            current_message=message,
            images=images,
            audios=audio_transcriptions,
        )

        run_config = build_run_config(
            thread_id=thread_id,
            kb_id=kb_id,
            model_name=provider.llm_model,
            demo_mode=provider.using_demo_llm,
            has_images=has_any_images,
            has_audio=bool(audio_transcriptions),
        )

        full_response = ""
        reasoning_notified = False
        citation_normalizer = _CitationStreamNormalizer(retrieved_chunks)

        async for mode, payload in agent.astream(
            {"messages": lc_messages},
            config=run_config,
            stream_mode=["updates", "messages"],
        ):
            if await is_disconnected():
                logger.info(f"客户端中断流式连接: thread={thread_id}")
                return

            if mode == "updates" and isinstance(payload, dict):
                if "tools" in payload and retrieved_chunks:
                    yield {
                        "type": "retrieval_done",
                        "retrieved_count": len(retrieved_chunks),
                        "sources": [
                            {
                                "id": idx + 1,
                                "text": ch["text"],
                                "source": ch["source"],
                                "page": ch["page"],
                                "chunk_id": ch["chunk_id"],
                                "score": ch.get("score", 0.0),
                                "parser": ch.get("parser", "pymupdf"),
                                "source_info": ch["source_info"],
                            }
                            for idx, ch in enumerate(retrieved_chunks)
                        ],
                    }
                    yield {"type": "status", "stage": "generating", "message": "正在结合检索证据生成回答..."}

            elif mode == "messages" and isinstance(payload, tuple) and len(payload) == 2:
                msg_chunk, metadata = payload
                node_name = metadata.get("langgraph_node") if isinstance(metadata, dict) else ""
                if node_name != "model" or not isinstance(msg_chunk, AIMessageChunk):
                    continue
                delta = _extract_chunk_text(msg_chunk.content)
                if not delta and not full_response and not reasoning_notified:
                    additional = getattr(msg_chunk, "additional_kwargs", None) or {}
                    if additional.get("reasoning_content"):
                        reasoning_notified = True
                        yield {"type": "status", "stage": "reasoning", "message": "模型正在深度推理中..."}
                if delta:
                    normalized_delta = citation_normalizer.feed(delta)
                    if normalized_delta:
                        full_response += normalized_delta
                        yield {"type": "content_delta", "content": normalized_delta}

        tail_delta = citation_normalizer.flush()
        if tail_delta:
            full_response += tail_delta
            yield {"type": "content_delta", "content": tail_delta}

        references = citation_normalizer.build_references()
        yield {
            "type": "message_complete",
            "full_content": full_response,
            "references": references,
            "retrieved_count": len(retrieved_chunks),
        }

    except Exception as exc:
        logger.error(f"Agent 流式响应异常: {type(exc).__name__}: {exc}")
        yield {
            "type": "error",
            "error": _format_friendly_llm_error(exc, provider.llm_model, has_any_images),
        }
    finally:
        await close_async_clients(http_async_client)
