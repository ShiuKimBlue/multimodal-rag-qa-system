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


def test_security_demo_key_isolation_ssrf_and_ip_rate_limit(monkeypatch):
    from datetime import timedelta
    from fastapi import HTTPException
    from core import security as sec_mod

    monkeypatch.setattr(sec_mod.settings, "embedding_api_key", "sk-server-emb")
    monkeypatch.setattr(sec_mod.settings, "asr_api_key", "sk-server-asr")
    monkeypatch.setattr(sec_mod.settings, "mineru_api_key", "tok-server-mineru")

    # 攻击者未传自定义 Key 但篡改 Base URL，服务端必须锁定回默认网关防密钥外泄
    demo_cfg = resolve_provider_config(
        Headers(
            {
                "x-embedding-base-url": "https://evil.example.com/v1",
                "x-embedding-model": "evil-emb",
                "x-asr-base-url": "https://evil.example.com/v1",
                "x-asr-model": "evil-asr",
                "x-mineru-base-url": "https://evil.example.com",
            }
        )
    )
    assert demo_cfg.using_demo_embedding is True
    assert demo_cfg.using_demo_asr is True
    assert demo_cfg.using_demo_mineru is True
    assert demo_cfg.embedding_base_url == sec_mod.settings.embedding_base_url.rstrip("/")
    assert demo_cfg.asr_base_url == sec_mod.settings.asr_base_url.rstrip("/")
    assert demo_cfg.mineru_base_url == sec_mod.settings.mineru_base_url.rstrip("/")

    # 自定义 Key 指向内网、元数据或非 HTTP 协议必须被 400 拦截
    for bad_url in (
        "http://127.0.0.1:8080/v1",
        "http://169.254.169.254/latest/meta-data",
        "http://localhost:11434/v1",
        "file:///etc/passwd",
    ):
        with pytest.raises(HTTPException) as exc_info:
            resolve_provider_config(
                Headers({"x-llm-api-key": "sk-user", "x-llm-base-url": bad_url})
            )
        assert exc_info.value.status_code == 400

    # extract_client_ip 取反向代理追加在最右侧的真实 IP
    fake_req = SimpleNamespace(
        headers={"x-forwarded-for": "1.1.1.1, 203.0.113.88"},
        client=SimpleNamespace(host="10.0.0.1"),
    )
    assert sec_mod.extract_client_ip(fake_req) == "203.0.113.88"

    # DemoRateLimiter 跨日后应清空旧 IP 桶防止内存无限增长
    limiter = DemoRateLimiter(per_minute=2, daily_cap=5)
    limiter.check_and_consume("198.51.100.2")
    assert "198.51.100.2" in limiter._ip_hits
    limiter._current_day = limiter._current_day - timedelta(days=1)
    limiter.check_and_consume("198.51.100.3")
    assert "198.51.100.2" not in limiter._ip_hits
    assert limiter._daily_count == 1


@pytest.mark.asyncio
async def test_rag_store_exact_chunk_counts_and_demo_doc_protection(tmp_path: Path, monkeypatch):
    import main as backend_main
    from services import rag_store as rag_store_mod

    store = HybridRAGStore(db_path=str(tmp_path / "counts_guard.db"))
    store.ensure_demo_seeded()

    # 校验 list_knowledge_bases 不再因双 LEFT JOIN 产生文档数×切片数笛卡尔积放大
    kbs = {kb["id"]: kb for kb in store.list_knowledge_bases()}
    with store._connect() as conn:
        actual_elevator_chunks = conn.execute(
            "SELECT COUNT(*) AS cnt FROM chunks WHERE kb_id = ?", ("elevator_demo",)
        ).fetchone()["cnt"]
        actual_apparel_chunks = conn.execute(
            "SELECT COUNT(*) AS cnt FROM chunks WHERE kb_id = ?", ("apparel_aigc_demo",)
        ).fetchone()["cnt"]
    assert kbs["elevator_demo"]["doc_count"] == 3
    assert kbs["elevator_demo"]["chunk_count"] == actual_elevator_chunks
    assert kbs["apparel_aigc_demo"]["chunk_count"] == actual_apparel_chunks

    # 保护内置演示文档不可被删除，且接口返回 400
    with pytest.raises(ValueError, match="不允许删除"):
        store.delete_document("elevator_demo", "demo_policy_2026")

    monkeypatch.setattr(backend_main, "rag_store", store)
    monkeypatch.setattr(rag_store_mod, "rag_store", store)
    client = TestClient(backend_main.app)
    del_res = client.delete("/api/knowledge-bases/elevator_demo/documents/demo_policy_2026")
    assert del_res.status_code == 400

    # 无向量知识库执行检索时不得白白触发 Embedding API 调用
    provider = resolve_provider_config(Headers({"x-embedding-api-key": "sk-emb"}))
    emb_spy = AsyncMock(return_value=[[0.1, 0.2]])
    monkeypatch.setattr(store, "_compute_embeddings", emb_spy)
    hits = await store.search("elevator_demo", "补贴上限", top_k=3, provider=provider)
    assert len(hits) >= 1
    assert emb_spy.await_count == 0


@pytest.mark.asyncio
async def test_upload_streaming_limits_and_sanitized_errors(tmp_path: Path, monkeypatch):
    import httpx
    import main as backend_main
    from services import agent_service as agent_mod
    from services import asr_service as asr_mod
    from services import pdf_parser as pdf_mod
    from services import rag_store as rag_store_mod

    store = HybridRAGStore(db_path=str(tmp_path / "limits.db"))
    store.ensure_demo_seeded()
    monkeypatch.setattr(backend_main, "rag_store", store)
    monkeypatch.setattr(rag_store_mod, "rag_store", store)
    client = TestClient(backend_main.app)

    # 超限 PDF / 音频通过分块流式校验直接拒绝为 413
    monkeypatch.setattr(backend_main, "MAX_PDF_BYTES", 64)
    pdf_over = client.post(
        "/api/pdfs/upload",
        data={"kb_id": "elevator_demo", "parser_mode": "pymupdf"},
        files={"file": ("big.pdf", io.BytesIO(b"A" * 128), "application/pdf")},
    )
    assert pdf_over.status_code == 413

    monkeypatch.setattr(backend_main, "MAX_AUDIO_BYTES", 32)
    audio_over = client.post(
        "/api/audio/transcribe",
        headers={"X-Asr-Api-Key": "sk-asr"},
        files={"file": ("big.mp3", io.BytesIO(b"B" * 64), "audio/mpeg")},
    )
    assert audio_over.status_code == 413

    # httpx 超时归类为 504，不落入 500
    with patch(
        "main.transcribe_audio_with_qwen_asr",
        AsyncMock(side_effect=httpx.ReadTimeout("timed out")),
    ):
        timeout_res = client.post(
            "/api/audio/transcribe",
            headers={"X-Asr-Api-Key": "sk-asr"},
            files={"file": ("short.mp3", io.BytesIO(b"B" * 8), "audio/mpeg")},
        )
    assert timeout_res.status_code == 504

    # DashScope 凭证缺失字段不得把 signature/access_key 拼进异常消息
    class IncompletePolicyClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, *_args, **_kwargs):
            return SimpleNamespace(
                status_code=200,
                json=lambda: {
                    "data": {
                        "upload_host": "",
                        "oss_access_key_id": "ak-secret-123",
                        "signature": "sig-secret-456",
                    }
                },
            )

    provider = resolve_provider_config(Headers({"x-asr-api-key": "sk-asr"}))
    with patch("services.asr_service.httpx.AsyncClient", IncompletePolicyClient):
        with pytest.raises(RuntimeError) as exc_info:
            await asr_mod.transcribe_audio_with_diarization(b"bytes", "a.mp3", provider)
    assert "ak-secret-123" not in str(exc_info.value)
    assert "sig-secret-456" not in str(exc_info.value)

    # 乱序说话人语句应按 begin_time 排序后再合并
    segs, _, _ = asr_mod._parse_diarized_transcript(
        {
            "transcripts": [
                {
                    "sentences": [
                        {"speaker_id": 1, "begin_time": 5000, "end_time": 7000, "text": "后一句"},
                        {"speaker_id": 1, "begin_time": 1000, "end_time": 2500, "text": "前一句"},
                    ]
                }
            ]
        }
    )
    assert segs[0]["text"].startswith("前一句")

    # MinerU state=done 但无 full_zip_url 时抛 RuntimeError 而非误报超时；401 快速失败
    class DoneEmptyZipClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, *_args, **_kwargs):
            return SimpleNamespace(
                status_code=200,
                json=lambda: {"code": 0, "data": {"batch_id": "b1", "file_urls": ["https://oss.example.com/u"]}},
            )

        async def put(self, *_args, **_kwargs):
            return SimpleNamespace(status_code=200)

        async def get(self, *_args, **_kwargs):
            return SimpleNamespace(
                status_code=200,
                json=lambda: {"code": 0, "data": {"extract_result": [{"state": "done", "full_zip_url": ""}]}},
            )

    with patch("services.pdf_parser.httpx.AsyncClient", DoneEmptyZipClient), patch(
        "services.pdf_parser.asyncio.sleep", AsyncMock(return_value=None)
    ):
        with pytest.raises(RuntimeError, match="未返回结果下载地址"):
            await pdf_mod.parse_pdf_document(
                _make_sample_pdf_bytes(), "empty.pdf", parser_mode="mineru", mineru_api_key="tok"
            )

    # _format_friendly_llm_error 不透传未脱敏 SDK 原文
    friendly_unknown = agent_mod._format_friendly_llm_error(RuntimeError("internal stack /secret/path"), "gpt-4o", False)
    assert "/secret/path" not in friendly_unknown


@pytest.mark.asyncio
async def test_advanced_ssrf_streaming_qdrant_and_parser_edge_cases(tmp_path: Path, monkeypatch):
    import zipfile
    import httpx
    import openai
    from core import security as sec_mod
    from core.http_utils import download_bytes_with_limit
    from core.tracing import build_run_config
    import main as backend_main
    from services import agent_service as agent_mod
    from services import asr_service as asr_mod
    from services import pdf_parser as pdf_mod
    from services import rag_store as rag_store_mod

    # 1. validate_external_url 拦截 CGNAT、阿里云元数据、IPv4-mapped IPv6、整数/十六进制/缩写 IP、nip.io 与 DNS 返回内网 IP
    for ssrf_url in (
        "http://100.100.100.200/latest/meta-data",
        "http://100.64.0.1/v1",
        "http://[::ffff:127.0.0.1]/v1",
        "http://[::ffff:100.100.100.200]/v1",
        "http://2130706433/v1",
        "http://0x7f000001/v1",
        "http://127.1/v1",
        "http://127.0.0.1.nip.io/v1",
    ):
        with pytest.raises(ValueError):
            sec_mod.validate_external_url(ssrf_url)

    with patch(
        "core.security.socket.getaddrinfo",
        return_value=[(2, 1, 6, "", ("127.0.0.1", 0))],
    ):
        with pytest.raises(ValueError):
            sec_mod.validate_external_url("https://rebind.evil.test/v1")

    # 同主机不同 scheme（ftp）不得继承自定义 LLM Key，回退锁定服务端默认网关
    diff_scheme_cfg = resolve_provider_config(
        Headers(
            {
                "x-llm-api-key": "sk-user",
                "x-llm-base-url": "https://relay.example.com/v1",
                "x-asr-base-url": "ftp://relay.example.com/v1",
            }
        )
    )
    assert diff_scheme_cfg.using_demo_asr is True
    assert diff_scheme_cfg.asr_api_key != "sk-user"
    assert diff_scheme_cfg.asr_base_url == sec_mod.settings.asr_base_url.rstrip("/")

    # DemoRateLimiter 超 1000 IP 桶清理与日上限 429
    from fastapi import HTTPException

    limiter = DemoRateLimiter(per_minute=2, daily_cap=2)
    for idx in range(1002):
        limiter._ip_hits[f"198.51.{idx // 256}.{idx % 256}"].append(-999.0)
    limiter.check_and_consume("198.51.100.10")
    assert len(limiter._ip_hits) == 1
    limiter.check_and_consume("198.51.100.11")
    with pytest.raises(HTTPException) as cap_exc:
        limiter.check_and_consume("198.51.100.12")
    assert cap_exc.value.status_code == 429

    # 2. _read_upload_with_limit 在 upload.size=None 时真正走分块流截断及空文件校验
    class ChunkedUpload:
        def __init__(self, chunks):
            self._chunks = list(chunks)
            self.size = None
            self.closed = False

        async def read(self, _n=-1):
            return self._chunks.pop(0) if self._chunks else b""

        async def close(self):
            self.closed = True

    monkeypatch.setattr(backend_main, "UPLOAD_CHUNK_BYTES", 8)
    over_upload = ChunkedUpload([b"12345678", b"90123456", b"789"])
    with pytest.raises(HTTPException) as stream_over:
        await backend_main._read_upload_with_limit(over_upload, 12, "too big", "empty")
    assert stream_over.value.status_code == 413
    assert over_upload.closed is True

    empty_upload = ChunkedUpload([])
    with pytest.raises(HTTPException) as stream_empty:
        await backend_main._read_upload_with_limit(empty_upload, 12, "too big", "empty")
    assert stream_empty.value.status_code == 400
    assert empty_upload.closed is True

    # 3. HybridRAGStore(":memory:") 与单篇演示文档缺失恢复、混合打分及 Qdrant Mock 保护
    mem_store = HybridRAGStore(db_path=":memory:")
    mem_store.ensure_demo_seeded()
    assert len(mem_store.list_knowledge_bases()) == 2
    assert len(await mem_store.search("elevator_demo", "补贴上限", top_k=2)) >= 1

    with mem_store._connect() as conn:
        conn.execute("DELETE FROM chunks WHERE kb_id = ? AND doc_id = ?", ("elevator_demo", "demo_policy_2026"))
        conn.execute("DELETE FROM documents WHERE kb_id = ? AND doc_id = ?", ("elevator_demo", "demo_policy_2026"))
        conn.commit()
    mem_store.ensure_demo_seeded()
    assert any(d["doc_id"] == "demo_policy_2026" for d in mem_store.list_documents("elevator_demo"))

    # 混合库（含无向量演示块 + 有向量新增块）确保高向量命中不被等稀疏无向量块反超
    mixed_store = HybridRAGStore(db_path=str(tmp_path / "mixed.db"))
    mixed_store.create_knowledge_base(name="混合测试库", kb_id="mixed_kb")
    with mixed_store._connect() as conn:
        conn.execute(
            "INSERT INTO documents (doc_id, kb_id, filename, parser_mode, page_count, chunk_count, created_at) VALUES (?, ?, ?, ?, 1, 2, '2026-01-01')",
            ("d1", "mixed_kb", "doc.pdf", "pymupdf"),
        )
        conn.execute(
            "INSERT INTO chunks (id, kb_id, doc_id, source, page_number, chunk_id, parser_mode, content, embedding_json, created_at) VALUES (?, ?, ?, ?, 1, 0, 'pymupdf', ?, ?, '2026-01-01')",
            ("c_vec", "mixed_kb", "d1", "doc.pdf", "加装电梯补贴方案", json.dumps([1.0, 0.0])),
        )
        conn.execute(
            "INSERT INTO chunks (id, kb_id, doc_id, source, page_number, chunk_id, parser_mode, content, embedding_json, created_at) VALUES (?, ?, ?, ?, 1, 1, 'pymupdf', ?, NULL, '2026-01-01')",
            ("c_novec", "mixed_kb", "d1", "doc.pdf", "加装电梯补贴方案",),
        )
        conn.commit()
    monkeypatch.setattr(mixed_store, "_compute_embeddings", AsyncMock(return_value=[[1.0, 0.0]]))
    mixed_hits = await mixed_store.search(
        "mixed_kb",
        "加装电梯补贴方案",
        top_k=2,
        provider=resolve_provider_config(Headers({"x-embedding-api-key": "sk-emb"})),
    )
    assert mixed_hits[0]["chunk_key"] == "c_vec"

    # Qdrant payload index、维度冲突跳过及 hydrate_from_qdrant_sync 局部统计更新
    fake_qdrant = MagicMock()
    fake_qdrant.collection_exists.return_value = True
    fake_qdrant.get_collection.return_value = SimpleNamespace(
        config=SimpleNamespace(params=SimpleNamespace(vectors=SimpleNamespace(size=1536)))
    )
    mixed_store._qdrant = fake_qdrant
    mixed_store._upsert_qdrant_sync(
        [
            {
                "id": "k1",
                "kb_id": "mixed_kb",
                "doc_id": "d1",
                "source": "doc.pdf",
                "page_number": 1,
                "chunk_id": 0,
                "parser_mode": "pymupdf",
                "content": "text",
                "embedding": [0.1, 0.2],
            }
        ]
    )
    fake_qdrant.upsert.assert_not_called()

    fake_qdrant.scroll.return_value = (
        [
            SimpleNamespace(
                payload={
                    "chunk_key": "q1",
                    "kb_id": "cloud_kb",
                    "doc_id": "cloud_doc_1",
                    "source": "cloud.pdf",
                    "page_number": 3,
                    "chunk_id": 0,
                    "parser_mode": "mineru",
                    "content": "云端恢复切片",
                },
                vector=[0.5, 0.5],
            )
        ],
        None,
    )
    restored_cnt = mixed_store.hydrate_from_qdrant_sync()
    assert restored_cnt == 1
    assert fake_qdrant.create_payload_index.call_count >= 2
    with mixed_store._connect() as conn:
        d1_row = conn.execute("SELECT chunk_count FROM documents WHERE doc_id = 'd1'").fetchone()
        cloud_row = conn.execute("SELECT page_count, chunk_count FROM documents WHERE doc_id = 'cloud_doc_1'").fetchone()
    assert d1_row["chunk_count"] == 2
    assert cloud_row["page_count"] == 3 and cloud_row["chunk_count"] == 1

    # 4. pdf_parser 错误与压缩包流式防炸弹测试
    with pytest.raises(ValueError, match="无法打开该 PDF"):
        pdf_mod._parse_with_pymupdf_sync(b"not-a-pdf", "broken.pdf")

    with patch.object(pdf_mod.pymupdf, "open", return_value=SimpleNamespace(needs_pass=True, close=lambda: None)):
        with pytest.raises(ValueError, match="已加密"):
            pdf_mod._parse_with_pymupdf_sync(b"%PDF-1.4", "locked.pdf")

    class Polling401Client:
        def __init__(self, *args, **kwargs):
            self.poll_calls = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, *_args, **_kwargs):
            return SimpleNamespace(
                status_code=200,
                json=lambda: {"code": 0, "data": {"batch_id": "b1", "file_urls": ["https://oss.example.com/u"]}},
            )

        async def put(self, *_args, **_kwargs):
            return SimpleNamespace(status_code=200)

        async def get(self, *_args, **_kwargs):
            self.poll_calls += 1
            return SimpleNamespace(status_code=401)

    poll_401_client = Polling401Client()
    with patch("services.pdf_parser.httpx.AsyncClient", return_value=poll_401_client), patch(
        "services.pdf_parser.asyncio.sleep", AsyncMock(return_value=None)
    ):
        with pytest.raises(ValueError, match="Token 无效"):
            await pdf_mod.parse_pdf_document(
                _make_sample_pdf_bytes(), "401.pdf", parser_mode="mineru", mineru_api_key="tok"
            )
    assert poll_401_client.poll_calls == 1

    with pytest.raises(ValueError, match="压缩包已损坏"):
        pdf_mod._extract_pages_from_mineru_zip(b"bad-zip", 1)

    bad_json_zip = io.BytesIO()
    with zipfile.ZipFile(bad_json_zip, "w") as zf:
        zf.writestr("content_list.json", "{not valid json")
    with pytest.raises(ValueError, match="JSON 格式无效"):
        pdf_mod._extract_pages_from_mineru_zip(bad_json_zip.getvalue(), 1)

    monkeypatch.setattr(pdf_mod, "MAX_MINERU_MEMBER_BYTES", 8)
    bomb_zip = io.BytesIO()
    with zipfile.ZipFile(bomb_zip, "w") as zf:
        zf.writestr("content_list.json", json.dumps([{"page_idx": None, "text": "超过八个字节的内容"}]))
    with pytest.raises(ValueError, match="体积过大"):
        pdf_mod._extract_pages_from_mineru_zip(bomb_zip.getvalue(), 1)

    # download_bytes_with_limit 流式上限拦截
    class OversizedStreamClient:
        def stream(self, *_args, **_kwargs):
            class Ctx:
                async def __aenter__(self):
                    return SimpleNamespace(
                        status_code=200,
                        headers={},
                        aiter_bytes=lambda _sz: self._gen(),
                    )

                async def __aexit__(self, *args):
                    return False

                async def _gen(self):
                    yield b"12345"
                    yield b"67890"

            return Ctx()

    with pytest.raises(ValueError, match="超过安全上限"):
        await download_bytes_with_limit(OversizedStreamClient(), "https://oss.example.com/big.zip", 8, "测试文件")

    # 5. ASR 非 JSON 网关 502、结果 URL SSRF 拦截与 extra_body 降级重试
    client = TestClient(backend_main.app)
    monkeypatch.setattr(backend_main, "rag_store", mem_store)
    monkeypatch.setattr(rag_store_mod, "rag_store", mem_store)

    class HtmlGatewayClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, *_args, **_kwargs):
            return SimpleNamespace(status_code=200, json=MagicMock(side_effect=json.JSONDecodeError("bad", "<html>", 0)))

    with patch("services.asr_service.httpx.AsyncClient", HtmlGatewayClient):
        html_res = client.post(
            "/api/audio/transcribe",
            headers={"X-Asr-Api-Key": "sk-asr"},
            data={"diarize": "true"},
            files={"file": ("m.mp3", io.BytesIO(b"1234"), "audio/mpeg")},
        )
    assert html_res.status_code == 502

    class SsrfResultClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, **_kwargs):
            if "/api/v1/uploads" in url:
                return SimpleNamespace(
                    status_code=200,
                    json=lambda: {
                        "data": {
                            "upload_host": "https://oss.example.com",
                            "upload_dir": "d/1",
                            "oss_access_key_id": "ak",
                            "signature": "s",
                            "policy": "p",
                        }
                    },
                )
            return SimpleNamespace(
                status_code=200,
                json=lambda: {
                    "output": {
                        "task_status": "SUCCEEDED",
                        "results": [{"transcription_url": "http://169.254.169.254/latest/meta-data"}],
                    }
                },
            )

        async def post(self, url, **_kwargs):
            if "oss.example.com" in url:
                return SimpleNamespace(status_code=200)
            return SimpleNamespace(status_code=200, json=lambda: {"output": {"task_id": "t-ssrf"}})

    with patch("services.asr_service.httpx.AsyncClient", SsrfResultClient), patch(
        "services.asr_service.asyncio.sleep", AsyncMock(return_value=None)
    ):
        ssrf_res = client.post(
            "/api/audio/transcribe",
            headers={"X-Asr-Api-Key": "sk-asr"},
            data={"diarize": "true"},
            files={"file": ("m.mp3", io.BytesIO(b"1234"), "audio/mpeg")},
        )
    assert ssrf_res.status_code == 400

    # extra_body 报错时降级重试一次
    mock_asr_client = MagicMock()
    mock_asr_client.chat.completions.create = AsyncMock(
        side_effect=[
            RuntimeError("unrecognized request argument: extra_body"),
            SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="降级重试成功"))]),
        ]
    )
    with patch("services.asr_service.AsyncOpenAI", return_value=mock_asr_client):
        retried = await asr_mod.transcribe_audio_with_qwen_asr(
            b"fake-bytes",
            "retry.mp3",
            resolve_provider_config(Headers({"x-asr-api-key": "sk-asr"})),
        )
    assert retried["transcription"] == "降级重试成功"
    assert mock_asr_client.chat.completions.create.await_count == 2

    # 6. agent_service recursion_limit、历史图片报错提示与防误判数字串
    cfg = build_run_config(
        thread_id="t1", kb_id="elevator_demo", model_name="m", demo_mode=True, has_images=True, has_audio=False
    )
    assert cfg["recursion_limit"] == 12

    req_err = RuntimeError("request req_40123 failed due to 4290 tokens")
    msg_req = agent_mod._format_friendly_llm_error(req_err, "gpt-4o", False)
    assert "认证失败" not in msg_req and "限流" not in msg_req

    timeout_msg = agent_mod._format_friendly_llm_error(
        openai.APITimeoutError(request=httpx.Request("POST", "https://api.example.com")),
        "gpt-4o",
        False,
    )
    assert "超时" in timeout_msg

    # 当历史消息含图片而当前轮无图时，触发 vision 错误应提示切换视觉模型
    class VisionFailChatModel:
        def __init__(self, **_kwargs):
            pass

        def bind_tools(self, *_args, **_kwargs):
            return self

        async def astream(self, *_args, **_kwargs):
            raise RuntimeError("This model does not support image_url input")
            yield

    with patch("services.agent_service.ChatOpenAI", return_value=VisionFailChatModel()):
        vision_events = [
            evt
            async for evt in agent_mod.stream_rag_agent_response(
                message="继续追问上图",
                images=[],
                audio_transcriptions=[],
                history=[{"role": "user", "content": "看图", "images": ["data:image/png;base64,AAA"]}],
                kb_id="elevator_demo",
                top_k=2,
                thread_id="t-img-hist",
                provider=resolve_provider_config(Headers({"x-llm-api-key": "sk-user", "x-llm-model": "text-only"})),
                is_disconnected=AsyncMock(return_value=False),
            )
        ]
    assert vision_events[-1]["type"] == "error"
    assert "不支持图片输入" in vision_events[-1]["error"]



