import asyncio
from contextlib import asynccontextmanager
import importlib.metadata
import json
from pathlib import Path
from typing import Any, Dict, List

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from loguru import logger
from pydantic import BaseModel, Field

from core.config import BACKEND_DIR, settings
from core.security import demo_rate_limiter, extract_client_ip, resolve_provider_config
from core.tracing import configure_langsmith_env
from services.agent_service import stream_rag_agent_response
from services.asr_service import (
    transcribe_audio_with_diarization,
    transcribe_audio_with_qwen_asr,
)
from services.demo_seed import DEMO_KB_ID
from services.pdf_parser import parse_pdf_document
from services.rag_store import rag_store


MAX_PDF_BYTES = 30 * 1024 * 1024  # 30MB 上限


def _get_pkg_version(name: str) -> str:
    try:
        return importlib.metadata.version(name)
    except Exception:
        return "unknown"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    logs_dir = BACKEND_DIR / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    logger.add(
        str(logs_dir / "app.log"),
        rotation="20 MB",
        retention="7 days",
        level=settings.log_level,
    )
    configure_langsmith_env()
    rag_store.ensure_demo_seeded()
    if settings.qdrant_enabled:
        try:
            await asyncio.to_thread(rag_store.hydrate_from_qdrant_sync)
        except Exception as exc:
            logger.warning(f"启动时同步 Qdrant 知识库失败: {exc}")
    logger.info("多模态RAG智能问答系统后端就绪")
    yield


app = FastAPI(
    title="多模态RAG智能问答系统 API",
    description="基于 LangChain + PyMuPDF / MinerU v4 + Qwen3-ASR 的轻量持久化 RAG 服务",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins_list,
    allow_origin_regex=settings.allowed_origin_regex or None,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class AudioTranscriptItem(BaseModel):
    filename: str = Field(default="音频")
    transcription: str = Field(default="")


class HistoryItem(BaseModel):
    role: str
    content: str = Field(default="")
    images: List[str] = Field(default_factory=list)
    audio_transcriptions: List[AudioTranscriptItem] = Field(default_factory=list)


class ChatRequest(BaseModel):
    message: str = Field(default="")
    images: List[str] = Field(default_factory=list)
    audio_transcriptions: List[AudioTranscriptItem] = Field(default_factory=list)
    history: List[HistoryItem] = Field(default_factory=list)
    kb_id: str = Field(default=DEMO_KB_ID)
    model: str = Field(default="")
    thread_id: str = Field(default="default-thread")
    top_k: int = Field(default=5, ge=1, le=12)


class CreateKBRequest(BaseModel):
    id: str = Field(default="")
    name: str = Field(..., min_length=1, max_length=80)
    description: str = Field(default="", max_length=240)


def _sse_line(payload: Dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _sse_headers() -> Dict[str, str]:
    return {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
    }


@app.get("/")
@app.get("/api/health")
async def health_check():
    """健康检查与服务端能力自检（用于 Render 探活与前端冷启动状态展示）。"""
    kbs = rag_store.list_knowledge_bases()
    return {
        "status": "ok",
        "service": "multimodal-rag-api",
        "langchain_version": _get_pkg_version("langchain"),
        "demo_ready": bool(kbs),
        "demo_llm_configured": bool(settings.llm_api_key.strip()),
        "demo_default_model": settings.default_model,
        "demo_embedding_configured": bool(settings.embedding_api_key.strip()),
        "demo_asr_configured": bool(settings.asr_api_key.strip()),
        "demo_mineru_configured": bool(settings.mineru_api_key.strip()),
        "vector_backend": "qdrant_hybrid" if settings.qdrant_enabled else "sqlite_hybrid",
        "knowledge_bases_count": len(kbs),
    }


@app.get("/api/knowledge-bases")
async def list_knowledge_bases():
    return {"knowledge_bases": rag_store.list_knowledge_bases()}


@app.post("/api/knowledge-bases")
async def create_knowledge_base(payload: CreateKBRequest):
    try:
        return rag_store.create_knowledge_base(
            name=payload.name,
            description=payload.description,
            kb_id=payload.id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/knowledge-bases/{kb_id}/documents")
async def list_kb_documents(kb_id: str):
    return {"documents": rag_store.list_documents(kb_id)}


@app.delete("/api/knowledge-bases/{kb_id}/documents/{doc_id}")
async def delete_kb_document(kb_id: str, doc_id: str):
    deleted = rag_store.delete_document(kb_id, doc_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="文档不存在或已被删除")
    return {"success": True, "doc_id": doc_id}


@app.delete("/api/knowledge-bases/{kb_id}")
async def delete_knowledge_base(kb_id: str):
    try:
        deleted = rag_store.delete_knowledge_base(kb_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="知识库不存在")
    return {"success": True, "kb_id": kb_id}


@app.post("/api/pdfs/upload")
async def upload_and_index_pdf(
    request: Request,
    file: UploadFile = File(...),
    kb_id: str = Form(default=DEMO_KB_ID),
    parser_mode: str = Form(default="pymupdf"),
):
    """解析 PDF（PyMuPDF 快通道或 MinerU v4 高精度通道），切分并持久化入库，流式推送进度。"""
    filename = file.filename or "document.pdf"
    if Path(filename).suffix.lower() != ".pdf":
        raise HTTPException(status_code=400, detail="仅支持上传 PDF 格式文档")

    pdf_bytes = await file.read()
    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="上传的 PDF 文件为空")
    if len(pdf_bytes) > MAX_PDF_BYTES:
        raise HTTPException(status_code=400, detail="PDF 文件体积超过 30MB 上限")

    provider = resolve_provider_config(request.headers)
    if parser_mode.strip().lower() == "mineru" and provider.using_demo_mineru:
        demo_rate_limiter.check_and_consume(extract_client_ip(request))

    queue: asyncio.Queue[Dict[str, Any] | None] = asyncio.Queue()

    async def on_progress(step: str, progress: int, message: str) -> None:
        await queue.put({"type": "progress", "step": step, "progress": progress, "message": message})

    async def worker() -> None:
        try:
            await on_progress("parsing", 15, f"开始解析 {filename}...")
            parsed = await parse_pdf_document(
                pdf_bytes=pdf_bytes,
                filename=filename,
                parser_mode=parser_mode,
                mineru_api_key=provider.mineru_api_key,
                mineru_base_url=provider.mineru_base_url,
                on_progress=on_progress,
            )
            await on_progress("indexing", 82, f"已完成 {parsed.page_count} 页解析，正在切分并写入知识库...")
            doc_info = await rag_store.ingest_document(
                kb_id=kb_id.strip() or DEMO_KB_ID,
                parsed=parsed,
                provider=provider,
            )
            await on_progress("done", 100, f"入库完成，共生成 {doc_info['chunk_count']} 个可检索切片")
            await queue.put({"type": "complete", "document": doc_info, "kb_id": doc_info["kb_id"]})
        except Exception as exc:
            logger.error(f"PDF 解析入库失败 ({filename}): {exc}")
            await queue.put({"type": "error", "error": str(exc)})
        finally:
            await queue.put(None)

    async def event_stream():
        task = asyncio.create_task(worker())
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield _sse_line(item)
            yield "data: [DONE]\n\n"
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers=_sse_headers(),
    )


@app.post("/api/audio/transcribe")
async def transcribe_audio(
    request: Request,
    file: UploadFile = File(...),
    diarize: bool = Form(default=False),
    speaker_count: int = Form(default=0),
):
    """使用 Qwen3-ASR 识别普通话/粤语语音，或按需启用 Fun-ASR 多说话人分离转写。"""
    provider = resolve_provider_config(request.headers)
    if provider.using_demo_asr:
        demo_rate_limiter.check_and_consume(extract_client_ip(request))

    audio_bytes = await file.read()
    filename = file.filename or "audio.mp3"
    try:
        if diarize:
            result = await transcribe_audio_with_diarization(
                audio_bytes=audio_bytes,
                filename=filename,
                provider=provider,
                speaker_count=speaker_count,
            )
        else:
            result = await transcribe_audio_with_qwen_asr(
                audio_bytes=audio_bytes,
                filename=filename,
                provider=provider,
            )
        return {"success": True, **result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail=str(exc)) from exc
    except Exception as exc:
        logger.error(f"音频转写失败: {exc}")
        raise HTTPException(status_code=500, detail=f"语音转写失败: {exc}") from exc


@app.post("/api/chat/stream")
async def chat_stream(request: Request, payload: ChatRequest):
    """基于持久化 RAG 知识库的 LangChain Agent 流式对话接口。"""
    provider = resolve_provider_config(request.headers, payload.model)
    if provider.using_demo_llm:
        demo_rate_limiter.check_and_consume(extract_client_ip(request))

    history_dicts = [
        {
            "role": item.role,
            "content": item.content,
            "images": item.images,
            "audio_transcriptions": [a.model_dump() for a in item.audio_transcriptions],
        }
        for item in payload.history
    ]
    audio_dicts = [a.model_dump() for a in payload.audio_transcriptions]

    async def event_stream():
        async for event in stream_rag_agent_response(
            message=payload.message,
            images=payload.images,
            audio_transcriptions=audio_dicts,
            history=history_dicts,
            kb_id=payload.kb_id.strip() or DEMO_KB_ID,
            top_k=payload.top_k,
            thread_id=payload.thread_id,
            provider=provider,
            is_disconnected=request.is_disconnected,
        ):
            yield _sse_line(event)
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers=_sse_headers(),
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host=settings.host,
        port=settings.port,
        log_level=settings.log_level.lower(),
    )
