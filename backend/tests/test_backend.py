import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient
import pymupdf
import pytest
from starlette.datastructures import Headers

# 确保 backend 目录在模块搜索路径中
BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from core.security import DemoRateLimiter, resolve_provider_config  # noqa: E402
from services.agent_service import (  # noqa: E402
    _CitationStreamNormalizer,
    build_langchain_messages,
    extract_references_from_content,
    normalize_citations_and_references,
)
from services.pdf_parser import parse_pdf_document  # noqa: E402
from services.rag_store import HybridRAGStore  # noqa: E402


def _make_sample_pdf_bytes() -> bytes:
    doc = pymupdf.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), "Page one: Elevator subsidy policy 2026 limit is 220000 RMB.")
    p2 = doc.new_page()
    p2.insert_text((72, 72), "Page two: MR-1000 minimum pit depth is 950mm.")
    data = doc.tobytes()
    doc.close()
    return data


def test_extract_references_dedup_and_bounds():
    chunks = [
        {"text": "chunk 1", "source": "a.pdf", "page": 1, "chunk_id": 0, "source_info": "a.pdf · 第 1 页"},
        {"text": "chunk 2", "source": "a.pdf", "page": 2, "chunk_id": 1, "source_info": "a.pdf · 第 2 页"},
        {"text": "chunk 3", "source": "b.pdf", "page": 3, "chunk_id": 0, "source_info": "b.pdf · 第 3 页"},
        {"text": "chunk 4", "source": "b.pdf", "page": 4, "chunk_id": 1, "source_info": "b.pdf · 第 4 页"},
    ]
    # 故意跳过 [2]、乱序引用 [4] 和 [1]、重复 [4]、越界 [0]/[99]、Markdown 链接及代码块
    raw = (
        "结论[4]，补充[1]，再次[4]，非法[0]和[99]，链接[3](https://example.com)。\n"
        "```python\nval = arr[2]\n```"
    )
    normalized, refs = normalize_citations_and_references(raw, chunks)
    assert "结论[1]，补充[2]，再次[1]，非法[0]和[99]，链接[3](https://example.com)。" in normalized
    assert "val = arr[2]" in normalized
    assert [r["id"] for r in refs] == [1, 2]
    assert refs[0]["page"] == 4
    assert refs[1]["page"] == 1
    assert extract_references_from_content("直接[3]再[1]", chunks)[0]["page"] == 3


def test_citation_stream_normalizer_handles_split_tokens():
    chunks = [
        {"text": f"chunk {i}", "source": "doc.pdf", "page": i, "chunk_id": i, "source_info": f"doc.pdf · 第 {i} 页"}
        for i in range(1, 6)
    ]
    normalizer = _CitationStreamNormalizer(chunks)
    tokens = ["补贴上限 22 万元[", "1", "]。", "审批条件[4", "]", "，流程[5][3]", "。"]
    streamed = "".join(normalizer.feed(tok) for tok in tokens) + normalizer.flush()
    assert streamed == "补贴上限 22 万元[1]。审批条件[2]，流程[3][4]。"
    refs = normalizer.build_references()
    assert [r["id"] for r in refs] == [1, 2, 3, 4]
    assert [r["page"] for r in refs] == [1, 4, 5, 3]


def test_build_langchain_messages_no_text_duplication():
    msgs = build_langchain_messages(
        history=[
            {"role": "user", "content": "第1轮", "images": ["data:image/png;base64,OLD1"], "audio_transcriptions": []},
            {"role": "user", "content": "第2轮", "images": ["data:image/png;base64,REC1"], "audio_transcriptions": []},
            {"role": "user", "content": "历史问题", "images": ["data:image/png;base64,REC2"], "audio_transcriptions": []},
            {"role": "assistant", "content": "历史回答"},
        ],
        current_message="当前问题",
        images=["data:image/png;base64,AAA"],
        audios=[{"filename": "voice.m4a", "transcription": "呢部电梯点样报价"}],
    )
    assert len(msgs) == 5
    # 超过最近 2 条历史用户轮次的旧图片应压缩为文本占位
    assert isinstance(msgs[0].content, list)
    assert all(b["type"] == "text" for b in msgs[0].content)
    assert any(b["type"] == "image_url" for b in msgs[1].content)
    assert any(b["type"] == "image_url" for b in msgs[2].content)
    assert isinstance(msgs[4].content, list)
    text_parts = [b["text"] for b in msgs[4].content if b["type"] == "text"]
    assert text_parts == ["当前问题", "[语音转写 - voice.m4a] 呢部电梯点样报价"]


def test_resolve_provider_config_and_same_host_inheritance():
    headers = Headers(
        {
            "x-llm-api-key": "sk-relay-custom",
            "x-llm-base-url": "https://relay.example.com/v1",
            "x-llm-model": "LongCat-2.5",
            "x-embedding-base-url": "https://relay.example.com/v1",
            "x-asr-base-url": "https://relay.example.com/v1",
        }
    )
    cfg = resolve_provider_config(headers)
    assert cfg.using_demo_llm is False
    assert cfg.llm_api_key == "sk-relay-custom"
    # 同域名中转站自动复用 Key 给 ASR 与 Embedding
    assert cfg.asr_api_key == "sk-relay-custom"
    assert cfg.embedding_api_key == "sk-relay-custom"

    # 未传自定义 LLM Key（演示模式）时忽略旧网关/模型头，固定回退服务端默认配对配置
    demo_cfg = resolve_provider_config(
        Headers(
            {
                "x-llm-base-url": "https://api.deepseek.com/v1",
                "x-llm-model": "deepseek-flash",
            }
        ),
        request_model="deepseek-flash",
    )
    assert demo_cfg.using_demo_llm is True
    assert demo_cfg.llm_base_url == "https://api.longcat.chat/openai"
    assert demo_cfg.llm_model == "LongCat-2.5"


def test_demo_rate_limiter_enforces_limit():
    from fastapi import HTTPException

    limiter = DemoRateLimiter(per_minute=2, daily_cap=5)
    limiter.check_and_consume("1.2.3.4")
    limiter.check_and_consume("1.2.3.4")
    with pytest.raises(HTTPException) as exc_info:
        limiter.check_and_consume("1.2.3.4")
    assert exc_info.value.status_code == 429


@pytest.mark.asyncio
async def test_pymupdf_and_hybrid_rag_store(tmp_path: Path):
    pdf_bytes = _make_sample_pdf_bytes()
    parsed = await parse_pdf_document(pdf_bytes, "test_spec.pdf", parser_mode="pymupdf")
    assert parsed.page_count == 2
    assert parsed.pages[0].page_number == 1
    assert parsed.pages[1].page_number == 2

    store = HybridRAGStore(db_path=str(tmp_path / "test_rag.db"))
    store.ensure_demo_seeded()
    kbs = store.list_knowledge_bases()
    assert any(kb["id"] == "elevator_demo" and kb["doc_count"] == 3 for kb in kbs)
    assert any(kb["id"] == "apparel_aigc_demo" and kb["doc_count"] == 3 for kb in kbs)

    # 验证混合关键词检索（MR-1000 应命中 MR-1000 技术规范）
    hits = await store.search("elevator_demo", "MR-1000 最低极限底坑深度是多少", top_k=3)
    assert len(hits) >= 1
    assert any("950mm" in h["text"] for h in hits)

    # 验证服装电商 AIGC 中台演示库检索精准度（算力成本 & 违禁词规范）
    apparel_hits = await store.search(
        "apparel_aigc_demo", "RTX 4090 私有化 ComfyUI 单张推理成本与盈亏平衡点", top_k=3
    )
    assert len(apparel_hits) >= 1
    assert any("0.015" in h["text"] and h["page"] == 2 for h in apparel_hits)

    # 模拟旧版数据库升级：仅保留 elevator_demo 时再次调用 ensure_demo_seeded 应幂等补齐新库且不重复插入旧库
    with store._connect() as conn:
        conn.execute("DELETE FROM chunks WHERE kb_id = ?", ("apparel_aigc_demo",))
        conn.execute("DELETE FROM documents WHERE kb_id = ?", ("apparel_aigc_demo",))
        conn.execute("DELETE FROM knowledge_bases WHERE id = ?", ("apparel_aigc_demo",))
        conn.commit()
    store.ensure_demo_seeded()
    reseeded_kbs = {kb["id"]: kb for kb in store.list_knowledge_bases()}
    assert reseeded_kbs["elevator_demo"]["doc_count"] == 3
    assert reseeded_kbs["apparel_aigc_demo"]["doc_count"] == 3

    # 上传新文档到自定义知识库并验证页码保留
    store.create_knowledge_base(name="测试库", kb_id="custom_kb")
    doc_info = await store.ingest_document("custom_kb", parsed)
    assert doc_info["page_count"] == 2
    custom_hits = await store.search("custom_kb", "MR-1000 pit depth", top_k=2)
    assert custom_hits[0]["page"] == 2

    assert store.delete_document("custom_kb", doc_info["doc_id"]) is True
    assert store.list_documents("custom_kb") == []
    with pytest.raises(ValueError):
        store.delete_knowledge_base("elevator_demo")
    with pytest.raises(ValueError):
        store.delete_knowledge_base("apparel_aigc_demo")
    assert store.delete_knowledge_base("custom_kb") is True


def test_fastapi_endpoints_and_sse_contract(tmp_path: Path, monkeypatch):
    import main as backend_main
    from services import rag_store as rag_store_mod

    isolated_store = HybridRAGStore(db_path=str(tmp_path / "api_test.db"))
    isolated_store.ensure_demo_seeded()
    monkeypatch.setattr(backend_main, "rag_store", isolated_store)
    monkeypatch.setattr(rag_store_mod, "rag_store", isolated_store)

    client = TestClient(backend_main.app)

    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["demo_ready"] is True

    # 测试上传 PDF SSE 流
    pdf_bytes = _make_sample_pdf_bytes()
    upload_res = client.post(
        "/api/pdfs/upload",
        data={"kb_id": "elevator_demo", "parser_mode": "pymupdf"},
        files={"file": ("uploaded_policy.pdf", io.BytesIO(pdf_bytes), "application/pdf")},
    )
    assert upload_res.status_code == 200
    events = [
        json.loads(line[6:])
        for line in upload_res.text.splitlines()
        if line.startswith("data: ") and line[6:].strip() != "[DONE]"
    ]
    assert any(e["type"] == "complete" and e["document"]["filename"] == "uploaded_policy.pdf" for e in events)

    # 测试 Qwen3-ASR 端点（mock AsyncOpenAI）
    mock_choice = SimpleNamespace(message=SimpleNamespace(content="我想问下加装电梯补贴点申请"))
    mock_completion = SimpleNamespace(choices=[mock_choice])
    mock_client_instance = MagicMock()
    mock_client_instance.chat.completions.create = AsyncMock(return_value=mock_completion)

    with patch("services.asr_service.AsyncOpenAI", return_value=mock_client_instance):
        asr_res = client.post(
            "/api/audio/transcribe",
            headers={"X-Asr-Api-Key": "sk-test-asr"},
            files={"file": ("cantonese.mp3", io.BytesIO(b"fake-mp3-bytes"), "audio/mpeg")},
        )
    assert asr_res.status_code == 200
    assert asr_res.json()["transcription"] == "我想问下加装电梯补贴点申请"
    assert asr_res.json()["model"] == "qwen3-asr-flash"

    # 测试 Chat SSE 端点（mock stream_rag_agent_response 校验 SSE 协议契约）
    async def fake_stream(**_kwargs):
        yield {"type": "status", "stage": "thinking", "message": "检索中..."}
        yield {"type": "content_delta", "content": "补贴上限为22万元[1]。"}
        yield {
            "type": "message_complete",
            "full_content": "补贴上限为22万元[1]。",
            "references": [
                {
                    "id": 1,
                    "text": "总补贴上限为每台22万元",
                    "source": "2026政策.pdf",
                    "page": 2,
                    "chunk_id": 0,
                    "source_info": "2026政策.pdf · 第 2 页",
                }
            ],
            "retrieved_count": 1,
        }

    with patch("main.stream_rag_agent_response", side_effect=fake_stream):
        chat_res = client.post(
            "/api/chat/stream",
            headers={"X-LLM-Api-Key": "sk-test-llm"},
            json={
                "message": "补贴上限是多少？",
                "history": [],
                "kb_id": "elevator_demo",
                "model": "deepseek-flash",
                "thread_id": "t-1",
            },
        )
    assert chat_res.status_code == 200
    chat_events = [
        json.loads(line[6:])
        for line in chat_res.text.splitlines()
        if line.startswith("data: ") and line[6:].strip() != "[DONE]"
    ]
    assert chat_events[-1]["type"] == "message_complete"
    assert chat_events[-1]["references"][0]["id"] == 1


@pytest.mark.asyncio
async def test_mineru_v4_pipeline_and_zip_pages():
    import zipfile

    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w") as zf:
        zf.writestr(
            "result_content_list.json",
            json.dumps(
                [
                    {"page_idx": 0, "text": "第一页表格标题"},
                    {"page_idx": 2, "table_body": "<table><tr><td>第3页参数</td></tr></table>"},
                ],
                ensure_ascii=False,
            ),
        )
    zip_bytes = zip_buf.getvalue()

    put_headers_seen = {}

    class FakeAsyncClient:
        def __init__(self, **_kwargs):
            self.poll_count = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def post(self, url, **_kwargs):
            assert url.endswith("/api/v4/file-urls/batch")
            return SimpleNamespace(
                status_code=200,
                text="ok",
                json=lambda: {
                    "code": 0,
                    "data": {
                        "batch_id": "batch_123",
                        "file_urls": ["https://oss.example.com/presigned-put"],
                    },
                },
            )

        async def put(self, url, **kwargs):
            assert url == "https://oss.example.com/presigned-put"
            put_headers_seen.update(kwargs.get("headers") or {})
            return SimpleNamespace(status_code=200, text="ok")

        async def get(self, url, **_kwargs):
            if "extract-results/batch/batch_123" in url:
                self.poll_count += 1
                state = "processing" if self.poll_count == 1 else "done"
                return SimpleNamespace(
                    status_code=200,
                    json=lambda: {
                        "code": 0,
                        "data": {
                            "extract_result": [
                                {
                                    "state": state,
                                    "full_zip_url": "https://oss.example.com/out.zip",
                                }
                            ]
                        },
                    },
                )
            assert url == "https://oss.example.com/out.zip"
            return SimpleNamespace(status_code=200, content=zip_bytes)

    with patch("services.pdf_parser.httpx.AsyncClient", FakeAsyncClient), patch(
        "services.pdf_parser.asyncio.sleep", AsyncMock(return_value=None)
    ):
        parsed = await parse_pdf_document(
            _make_sample_pdf_bytes(),
            "scan.pdf",
            parser_mode="mineru",
            mineru_api_key="tok-mineru",
            mineru_base_url="https://mineru.net",
        )

    assert "Authorization" not in put_headers_seen
    assert parsed.parser_mode == "mineru"
    assert [p.page_number for p in parsed.pages] == [1, 3]
    assert "第3页参数" in parsed.pages[1].text


@pytest.mark.asyncio
async def test_stream_rag_agent_response_with_tool_calling(tmp_path: Path, monkeypatch):
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage, AIMessageChunk, ToolMessage
    from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
    from services import agent_service as agent_mod

    isolated_store = HybridRAGStore(db_path=str(tmp_path / "agent_e2e.db"))
    isolated_store.ensure_demo_seeded()
    monkeypatch.setattr(agent_mod, "rag_store", isolated_store)

    class FakeToolChatModel(BaseChatModel):
        @property
        def _llm_type(self) -> str:
            return "fake-tool-chat"

        def bind_tools(self, tools, **_kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            has_tool_msg = any(isinstance(m, ToolMessage) for m in messages)
            if not has_tool_msg:
                msg = AIMessage(
                    content="",
                    tool_calls=[
                        {"name": "retrieve_knowledge", "args": {"query": "22万元 补贴上限"}, "id": "call_1"}
                    ],
                )
            else:
                msg = AIMessage(content="根据政策，六层及以下每台补贴上限为22万元[1]。")
            return ChatResult(generations=[ChatGeneration(message=msg)])

        async def _astream(self, messages, stop=None, run_manager=None, **kwargs):
            has_tool_msg = any(isinstance(m, ToolMessage) for m in messages)
            if not has_tool_msg:
                yield ChatGenerationChunk(
                    message=AIMessageChunk(
                        content="",
                        tool_call_chunks=[
                            {
                                "name": "retrieve_knowledge",
                                "args": '{"query": "22万元 补贴上限"}',
                                "id": "call_1",
                                "index": 0,
                            }
                        ],
                    )
                )
            else:
                for token in ["根据政策，", "每台补贴上限为22万元[1]。"]:
                    yield ChatGenerationChunk(message=AIMessageChunk(content=token))

    provider = resolve_provider_config(
        Headers({"x-llm-api-key": "sk-fake", "x-llm-model": "fake-model"})
    )

    async def never_disconnected() -> bool:
        return False

    events = []
    with patch("services.agent_service.ChatOpenAI", return_value=FakeToolChatModel()):
        async for evt in agent_mod.stream_rag_agent_response(
            message="2026老旧小区加装补贴上限是多少？",
            images=[],
            audio_transcriptions=[],
            history=[],
            kb_id="elevator_demo",
            top_k=3,
            thread_id="thread-e2e",
            provider=provider,
            is_disconnected=never_disconnected,
        ):
            events.append(evt)

    event_types = [e["type"] for e in events]
    assert "retrieval_done" in event_types
    assert "content_delta" in event_types
    assert event_types[-1] == "message_complete"
    complete = events[-1]
    assert "22万元[1]" in complete["full_content"]
    assert complete["retrieved_count"] >= 1
    assert len(complete["references"]) == 1
    assert complete["references"][0]["id"] == 1
    assert "2026老旧小区加装电梯" in complete["references"][0]["source"]


def test_speaker_diarization_pipeline_and_endpoint(tmp_path: Path, monkeypatch):
    import main as backend_main
    from services import rag_store as rag_store_mod

    isolated_store = HybridRAGStore(db_path=str(tmp_path / "diarize_test.db"))
    isolated_store.ensure_demo_seeded()
    monkeypatch.setattr(backend_main, "rag_store", isolated_store)
    monkeypatch.setattr(rag_store_mod, "rag_store", isolated_store)

    oss_auth_leak: list[str] = []
    json_auth_leak: list[str] = []
    submitted_payloads: list[dict] = []

    result_payload = {
        "transcripts": [
            {
                "channel_id": 0,
                "sentences": [
                    {"speaker_id": 10, "begin_time": 1000, "end_time": 3500, "text": "大家好，"},
                    {"speaker_id": 10, "begin_time": 4000, "end_time": 7000, "text": "今天核对加装预算。"},
                    {"speaker_id": 20, "begin_time": 8000, "end_time": 12000, "text": "六层补贴上限是22万元。"},
                ],
            }
        ]
    }

    class FakeAsrAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, headers=None, params=None, follow_redirects=False):
            headers = headers or {}
            if "/api/v1/uploads" in url:
                assert params["action"] == "getPolicy"
                return SimpleNamespace(
                    status_code=200,
                    json=lambda: {
                        "data": {
                            "upload_host": "https://dashscope-temp-oss.example.com",
                            "upload_dir": "dashscope-instant/demo/2026",
                            "oss_access_key_id": "ak-demo",
                            "signature": "sig-demo",
                            "policy": "pol-demo",
                            "x_oss_object_acl": "private",
                            "x_oss_forbid_overwrite": "true",
                        }
                    },
                )
            if "/api/v1/tasks/task-asr-1" in url:
                return SimpleNamespace(
                    status_code=200,
                    json=lambda: {
                        "output": {
                            "task_status": "SUCCEEDED",
                            "results": [
                                {"transcription_url": "https://signed-oss.example.com/result.json"}
                            ],
                        }
                    },
                )
            assert url == "https://signed-oss.example.com/result.json"
            if "Authorization" in headers:
                json_auth_leak.append(headers["Authorization"])
            return SimpleNamespace(status_code=200, json=lambda: result_payload)

        async def post(self, url, headers=None, json=None, files=None):
            headers = headers or {}
            if "dashscope-temp-oss.example.com" in url:
                if "Authorization" in headers:
                    oss_auth_leak.append(headers["Authorization"])
                assert files and files[-1][0] == "file"
                return SimpleNamespace(status_code=200, text="OK")
            if "/api/v1/services/audio/asr/transcription" in url:
                assert headers.get("X-DashScope-OssResourceResolve") == "enable"
                assert headers.get("X-DashScope-Async") == "enable"
                submitted_payloads.append(json)
                return SimpleNamespace(
                    status_code=200,
                    json=lambda: {"output": {"task_id": "task-asr-1"}},
                )
            raise AssertionError(f"Unexpected POST url: {url}")

    client = TestClient(backend_main.app)
    with patch("services.asr_service.httpx.AsyncClient", FakeAsrAsyncClient), patch(
        "services.asr_service.asyncio.sleep", AsyncMock(return_value=None)
    ):
        res = client.post(
            "/api/audio/transcribe",
            headers={
                "X-Asr-Api-Key": "sk-dash-test",
                "X-Asr-Base-Url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "X-Asr-Model": "qwen3-asr-flash",
            },
            data={"diarize": "true", "speaker_count": "2"},
            files={"file": ("meeting.mp3", io.BytesIO(b"fake-audio-bytes"), "audio/mpeg")},
        )

    assert res.status_code == 200
    body = res.json()
    assert oss_auth_leak == []
    assert json_auth_leak == []
    assert submitted_payloads[0]["model"] == "fun-asr"
    assert submitted_payloads[0]["parameters"]["diarization_enabled"] is True
    assert submitted_payloads[0]["parameters"]["speaker_count"] == 2
    assert body["diarized"] is True
    assert body["model"] == "fun-asr"
    assert body["speakers"] == ["说话人 1", "说话人 2"]
    assert len(body["segments"]) == 2
    assert body["segments"][0]["speaker_label"] == "说话人 1"
    assert "今天核对加装预算" in body["segments"][0]["text"]
    assert body["segments"][1]["speaker_label"] == "说话人 2"
    assert "[00:01 - 00:07] 说话人 1：" in body["transcription"]


@pytest.mark.asyncio
async def test_diarization_edge_cases_and_audio_rag_stream(tmp_path: Path, monkeypatch):
    from services import agent_service as agent_mod
    from services import asr_service as asr_mod
    from services import rag_store as rag_store_mod
    import main as backend_main
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage, AIMessageChunk, ToolMessage
    from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
    from starlette.datastructures import Headers

    # 1. Float/negative timestamps clamp cleanly to non-negative ms
    segs, speakers, formatted = asr_mod._parse_diarized_transcript(
        {
            "transcripts": [
                {
                    "sentences": [
                        {"speaker_id": "A", "begin_time": -500, "end_time": "1200.8", "text": "核对六层补贴。"},
                    ]
                }
            ]
        }
    )
    assert speakers == ["说话人 1"]
    assert segs[0]["begin_ms"] == 0 and segs[0]["end_ms"] == 1200
    assert "[00:00 - 00:01] 说话人 1：核对六层补贴。" == formatted

    # 2. subtask_status=FAILED fails fast with RuntimeError instead of hanging until TimeoutError
    class FailedSubtaskClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, headers=None, params=None, follow_redirects=False):
            if "/api/v1/uploads" in url:
                return SimpleNamespace(
                    status_code=200,
                    json=lambda: {
                        "data": {
                            "upload_host": "https://oss.example.com",
                            "upload_dir": "dir/a",
                            "oss_access_key_id": "ak",
                            "signature": "sig",
                            "policy": "pol",
                        }
                    },
                )
            return SimpleNamespace(
                status_code=200,
                json=lambda: {
                    "output": {
                        "task_status": "SUCCEEDED",
                        "results": [{"subtask_status": "FAILED", "message": "AUDIO_DECODE_ERROR"}],
                    }
                },
            )

        async def post(self, url, headers=None, json=None, files=None):
            if "oss.example.com" in url:
                return SimpleNamespace(status_code=200, text="OK")
            return SimpleNamespace(status_code=200, json=lambda: {"output": {"task_id": "t-fail"}})

    provider = resolve_provider_config(
        Headers(
            {
                "x-llm-api-key": "sk-fake",
                "x-llm-model": "fake-model",
                "x-asr-api-key": "sk-asr-fake",
                "x-asr-base-url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
            }
        )
    )
    with patch("services.asr_service.httpx.AsyncClient", FailedSubtaskClient):
        with pytest.raises(RuntimeError, match="AUDIO_DECODE_ERROR"):
            await asr_mod.transcribe_audio_with_diarization(b"bytes", "bad.mp3", provider)

    # 3. Diarized audio transcript passed into agent triggers RAG + [1] citation
    isolated_store = HybridRAGStore(db_path=str(tmp_path / "audio_rag.db"))
    isolated_store.ensure_demo_seeded()
    monkeypatch.setattr(backend_main, "rag_store", isolated_store)
    monkeypatch.setattr(rag_store_mod, "rag_store", isolated_store)

    class FakeAudioRagChatModel(BaseChatModel):
        @property
        def _llm_type(self) -> str:
            return "fake-audio-rag"

        def bind_tools(self, tools, **_kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            has_tool_msg = any(isinstance(m, ToolMessage) for m in messages)
            if not has_tool_msg:
                msg = AIMessage(
                    content="",
                    tool_calls=[{"name": "retrieve_knowledge", "args": {"query": "22万元"}, "id": "c1"}],
                )
            else:
                msg = AIMessage(content="张经理提到的补贴按现行政策上限为22万元[1]。")
            return ChatResult(generations=[ChatGeneration(message=msg)])

        async def _astream(self, messages, stop=None, run_manager=None, **kwargs):
            has_tool_msg = any(isinstance(m, ToolMessage) for m in messages)
            if not has_tool_msg:
                yield ChatGenerationChunk(
                    message=AIMessageChunk(
                        content="",
                        tool_call_chunks=[
                            {"name": "retrieve_knowledge", "args": '{"query": "22万元"}', "id": "c1", "index": 0}
                        ],
                    )
                )
            else:
                yield ChatGenerationChunk(
                    message=AIMessageChunk(content="张经理提到的补贴按现行政策上限为22万元[1]。")
                )

    events = []
    with patch("services.agent_service.ChatOpenAI", return_value=FakeAudioRagChatModel()):
        async for evt in agent_mod.stream_rag_agent_response(
            message="生成会议纪要并核对张经理说的补贴",
            images=[],
            audio_transcriptions=[
                {"filename": "meeting.mp3", "transcription": "[00:01 - 00:05] 张经理：六层加装补贴上限是多少？"}
            ],
            history=[],
            kb_id="elevator_demo",
            top_k=3,
            thread_id="thread-audio-rag",
            provider=provider,
            is_disconnected=AsyncMock(return_value=False),
        ):
            events.append(evt)

    complete = events[-1]
    assert complete["type"] == "message_complete"
    assert "张经理提到的补贴按现行政策上限为22万元[1]" in complete["full_content"]
    assert len(complete["references"]) == 1
    assert complete["references"][0]["id"] == 1



