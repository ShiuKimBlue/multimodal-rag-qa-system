import asyncio
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
import sqlite3
import threading
import uuid
from typing import Any, Dict, Iterator, List, Optional

import jieba
from langchain_text_splitters import RecursiveCharacterTextSplitter
from loguru import logger
import numpy as np
from openai import AsyncOpenAI
from qdrant_client import QdrantClient
from qdrant_client.http import models as qdrant_models
from rank_bm25 import BM25Okapi

from core.config import settings
from core.http_utils import build_no_redirect_http_client, close_async_clients
from core.security import ProviderConfig
from services.demo_seed import DEMO_KB_IDS, get_demo_knowledge_bases
from services.pdf_parser import ParsedDocument


_CODE_TOKEN_RE = re.compile(r"[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*")


def tokenize_mixed_text(text: str) -> List[str]:
    """中英混合分词：保留型号/政策文号等字母数字编码，同时对中文做 jieba 分词。"""
    if not text:
        return []
    tokens: List[str] = [m.group(0).lower() for m in _CODE_TOKEN_RE.finditer(text)]
    for seg in jieba.lcut(text, cut_all=False):
        cleaned = seg.strip().lower()
        if cleaned and not cleaned.isspace() and re.search(r"[\u4e00-\u9fffA-Za-z0-9]", cleaned):
            tokens.append(cleaned)
    return tokens


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _cosine_similarity(vec_a: List[float], vec_b: List[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    a = np.asarray(vec_a, dtype=np.float32)
    b = np.asarray(vec_b, dtype=np.float32)
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom <= 1e-12:
        return 0.0
    return float(np.dot(a, b) / denom)


class HybridRAGStore:
    """轻量持久化混合检索库：SQLite + BM25 + 可选 Embedding 向量 / Qdrant Cloud。"""

    def __init__(self, db_path: str | None = None) -> None:
        self.db_path = db_path or str(settings.sqlite_path)
        self._lock = threading.Lock()
        self._splitter = RecursiveCharacterTextSplitter(
            chunk_size=750,
            chunk_overlap=120,
            separators=["\n\n", "\n", "。", "！", "？", "；", " ", ""],
        )
        self._memory_conn: Optional[sqlite3.Connection] = None
        if self.db_path == ":memory:":
            self._memory_conn = sqlite3.connect(":memory:", check_same_thread=False)
            self._memory_conn.row_factory = sqlite3.Row
            self._memory_conn.execute("PRAGMA foreign_keys = ON")
        self._qdrant: Optional[QdrantClient] = None
        if settings.qdrant_enabled:
            try:
                self._qdrant = QdrantClient(
                    url=settings.qdrant_url,
                    api_key=settings.qdrant_api_key,
                    timeout=15.0,
                )
                logger.info("已启用 Qdrant Cloud 云端向量持久化")
            except Exception as exc:
                logger.warning(f"Qdrant Cloud 初始化失败，回退至本地 SQLite 模式: {exc}")
                self._qdrant = None

        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        if self._memory_conn is not None:
            try:
                yield self._memory_conn
            except Exception:
                self._memory_conn.rollback()
                raise
            return

        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            yield conn
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        if self.db_path != ":memory:":
            Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS knowledge_bases (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    is_demo INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS documents (
                    doc_id TEXT PRIMARY KEY,
                    kb_id TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    parser_mode TEXT NOT NULL,
                    page_count INTEGER NOT NULL,
                    chunk_count INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (kb_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS chunks (
                    id TEXT PRIMARY KEY,
                    kb_id TEXT NOT NULL,
                    doc_id TEXT NOT NULL,
                    source TEXT NOT NULL,
                    page_number INTEGER NOT NULL,
                    chunk_id INTEGER NOT NULL,
                    parser_mode TEXT NOT NULL,
                    content TEXT NOT NULL,
                    embedding_json TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (kb_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_chunks_kb ON chunks(kb_id);
                CREATE INDEX IF NOT EXISTS idx_docs_kb ON documents(kb_id);
                """
            )
            conn.commit()

    def ensure_demo_seeded(self) -> None:
        """首次启动或升级后自动幂等装载所有预置演示知识库。"""
        with self._lock, self._connect() as conn:
            now = _now_iso()
            for kb_seed in get_demo_knowledge_bases():
                kb_id = kb_seed["kb_id"]
                existing = conn.execute(
                    "SELECT id FROM knowledge_bases WHERE id = ?", (kb_id,)
                ).fetchone()
                if not existing:
                    conn.execute(
                        """
                        INSERT INTO knowledge_bases (id, name, description, is_demo, created_at, updated_at)
                        VALUES (?, ?, ?, 1, ?, ?)
                        """,
                        (kb_id, kb_seed["name"], kb_seed["description"], now, now),
                    )

                existing_docs = {
                    row["doc_id"]
                    for row in conn.execute(
                        "SELECT doc_id FROM documents WHERE kb_id = ?", (kb_id,)
                    ).fetchall()
                }
                missing_docs = [d for d in kb_seed["documents"] if d["doc_id"] not in existing_docs]
                if not missing_docs:
                    continue

                for seed_doc in missing_docs:
                    doc_id = seed_doc["doc_id"]
                    filename = seed_doc["filename"]
                    parser_mode = seed_doc["parser_mode"]
                    pages = seed_doc["pages"]
                    chunk_rows: list[tuple] = []
                    seq = 0
                    for page in pages:
                        splits = self._splitter.split_text(page["text"])
                        for piece in splits:
                            cleaned = piece.strip()
                            if not cleaned:
                                continue
                            chunk_rows.append(
                                (
                                    f"{doc_id}_{seq}",
                                    kb_id,
                                    doc_id,
                                    filename,
                                    int(page["page_number"]),
                                    seq,
                                    parser_mode,
                                    cleaned,
                                    None,
                                    now,
                                )
                            )
                            seq += 1

                    conn.execute(
                        """
                        INSERT INTO documents (doc_id, kb_id, filename, parser_mode, page_count, chunk_count, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (doc_id, kb_id, filename, parser_mode, len(pages), len(chunk_rows), now),
                    )
                    conn.executemany(
                        """
                        INSERT INTO chunks (id, kb_id, doc_id, source, page_number, chunk_id, parser_mode, content, embedding_json, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        chunk_rows,
                    )
                logger.info(f"预置演示知识库 {kb_id} 初始化完成")
            conn.commit()

    def list_knowledge_bases(self) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT kb.id, kb.name, kb.description, kb.is_demo, kb.updated_at,
                       (SELECT COUNT(*) FROM documents d WHERE d.kb_id = kb.id) AS doc_count,
                       (SELECT COUNT(*) FROM chunks c WHERE c.kb_id = kb.id) AS chunk_count
                FROM knowledge_bases kb
                ORDER BY kb.is_demo DESC, kb.updated_at DESC
                """
            ).fetchall()
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "description": r["description"],
                "is_demo": bool(r["is_demo"]),
                "doc_count": int(r["doc_count"]),
                "chunk_count": int(r["chunk_count"]),
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def create_knowledge_base(self, name: str, description: str = "", kb_id: str = "") -> Dict[str, Any]:
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("知识库名称不能为空")
        resolved_id = (kb_id.strip() or f"kb_{uuid.uuid4().hex[:8]}").lower()
        resolved_id = re.sub(r"[^a-z0-9_-]+", "-", resolved_id).strip("-") or f"kb_{uuid.uuid4().hex[:8]}"
        now = _now_iso()
        with self._lock, self._connect() as conn:
            exists = conn.execute("SELECT id FROM knowledge_bases WHERE id = ?", (resolved_id,)).fetchone()
            if exists:
                raise ValueError(f"知识库 ID {resolved_id} 已存在")
            conn.execute(
                """
                INSERT INTO knowledge_bases (id, name, description, is_demo, created_at, updated_at)
                VALUES (?, ?, ?, 0, ?, ?)
                """,
                (resolved_id, clean_name, description.strip(), now, now),
            )
            conn.commit()
        return {
            "id": resolved_id,
            "name": clean_name,
            "description": description.strip(),
            "is_demo": False,
            "doc_count": 0,
            "chunk_count": 0,
            "updated_at": now,
        }

    def list_documents(self, kb_id: str) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT doc_id, kb_id, filename, parser_mode, page_count, chunk_count, created_at
                FROM documents
                WHERE kb_id = ?
                ORDER BY created_at DESC
                """,
                (kb_id,),
            ).fetchall()
        return [dict(r) for r in rows]

    def delete_document(self, kb_id: str, doc_id: str) -> bool:
        """删除自定义知识库中的单个文档（保护内置演示库文档不被删除）。"""
        if kb_id in DEMO_KB_IDS:
            raise ValueError("内置演示知识库文档不允许删除")
        with self._lock, self._connect() as conn:
            kb_row = conn.execute(
                "SELECT is_demo FROM knowledge_bases WHERE id = ?", (kb_id,)
            ).fetchone()
            if kb_row and kb_row["is_demo"]:
                raise ValueError("内置演示知识库文档不允许删除")
            cur = conn.execute(
                "DELETE FROM chunks WHERE kb_id = ? AND doc_id = ?", (kb_id, doc_id)
            )
            doc_cur = conn.execute(
                "DELETE FROM documents WHERE kb_id = ? AND doc_id = ?", (kb_id, doc_id)
            )
            conn.execute(
                "UPDATE knowledge_bases SET updated_at = ? WHERE id = ?", (_now_iso(), kb_id)
            )
            conn.commit()
            deleted = (cur.rowcount + doc_cur.rowcount) > 0

        if deleted and self._qdrant is not None:
            try:
                self._qdrant.delete(
                    collection_name=settings.qdrant_collection,
                    points_selector=qdrant_models.FilterSelector(
                        filter=qdrant_models.Filter(
                            must=[
                                qdrant_models.FieldCondition(
                                    key="kb_id", match=qdrant_models.MatchValue(value=kb_id)
                                ),
                                qdrant_models.FieldCondition(
                                    key="doc_id", match=qdrant_models.MatchValue(value=doc_id)
                                ),
                            ]
                        )
                    ),
                )
            except Exception as exc:
                logger.warning(f"Qdrant 删除文档失败（已清理 SQLite）: {exc}")
        return deleted

    def delete_knowledge_base(self, kb_id: str) -> bool:
        """删除自定义知识库及其全部切片（保护内置演示库不被误删）。"""
        if kb_id in DEMO_KB_IDS:
            raise ValueError("内置演示知识库不允许删除")
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, is_demo FROM knowledge_bases WHERE id = ?", (kb_id,)
            ).fetchone()
            if not row:
                return False
            if row["is_demo"]:
                raise ValueError("内置演示知识库不允许删除")
            conn.execute("DELETE FROM chunks WHERE kb_id = ?", (kb_id,))
            conn.execute("DELETE FROM documents WHERE kb_id = ?", (kb_id,))
            conn.execute("DELETE FROM knowledge_bases WHERE id = ?", (kb_id,))
            conn.commit()

        if self._qdrant is not None:
            try:
                self._qdrant.delete(
                    collection_name=settings.qdrant_collection,
                    points_selector=qdrant_models.FilterSelector(
                        filter=qdrant_models.Filter(
                            must=[
                                qdrant_models.FieldCondition(
                                    key="kb_id", match=qdrant_models.MatchValue(value=kb_id)
                                )
                            ]
                        )
                    ),
                )
            except Exception as exc:
                logger.warning(f"Qdrant 删除知识库失败（已清理 SQLite）: {exc}")
        return True

    async def _compute_embeddings(
        self, texts: List[str], provider: Optional[ProviderConfig]
    ) -> Optional[List[List[float]]]:
        if not texts or not provider or not provider.embedding_api_key:
            return None

        http_client = build_no_redirect_http_client(30.0)
        client = AsyncOpenAI(
            api_key=provider.embedding_api_key,
            base_url=provider.embedding_base_url,
            timeout=30.0,
            http_client=http_client,
        )
        vectors: List[List[float]] = []
        batch_size = 20
        try:
            for start in range(0, len(texts), batch_size):
                batch = texts[start : start + batch_size]
                res = await client.embeddings.create(
                    model=provider.embedding_model,
                    input=batch,
                )
                ordered = sorted(res.data, key=lambda item: item.index)
                vectors.extend([list(item.embedding) for item in ordered])
            return vectors
        except Exception as exc:
            logger.warning(f"Embedding 计算失败，自动降级为 BM25 关键词检索: {exc}")
            return None
        finally:
            await close_async_clients(client, http_client)

    def _ensure_qdrant_payload_indexes(self, collection: str) -> None:
        if self._qdrant is None:
            return
        for field_name in ("kb_id", "doc_id"):
            try:
                self._qdrant.create_payload_index(
                    collection_name=collection,
                    field_name=field_name,
                    field_schema=qdrant_models.PayloadSchemaType.KEYWORD,
                )
            except Exception as exc:
                logger.debug(f"Qdrant payload index ({field_name}) 跳过或已存在: {exc}")

    def _upsert_qdrant_sync(self, records: List[Dict[str, Any]]) -> None:
        if self._qdrant is None:
            return
        vector_records = [r for r in records if r.get("embedding")]
        if not vector_records:
            return
        dim = len(vector_records[0]["embedding"])
        collection = settings.qdrant_collection
        if not self._qdrant.collection_exists(collection):
            self._qdrant.create_collection(
                collection_name=collection,
                vectors_config=qdrant_models.VectorParams(
                    size=dim,
                    distance=qdrant_models.Distance.COSINE,
                ),
            )
            self._ensure_qdrant_payload_indexes(collection)
        else:
            try:
                info = self._qdrant.get_collection(collection)
                vectors_cfg = getattr(getattr(info, "config", None), "params", None)
                vectors_spec = getattr(vectors_cfg, "vectors", None)
                existing_dim = getattr(vectors_spec, "size", None)
                if isinstance(existing_dim, int) and existing_dim != dim:
                    logger.warning(
                        f"Qdrant 集合 {collection} 维度 ({existing_dim}) 与当前 Embedding 维度 ({dim}) 不一致，跳过同步以保护现有向量"
                    )
                    return
            except Exception as exc:
                logger.debug(f"读取 Qdrant 集合信息失败，尝试继续 upsert: {exc}")
            self._ensure_qdrant_payload_indexes(collection)
        points = [
            qdrant_models.PointStruct(
                id=str(uuid.uuid5(uuid.NAMESPACE_DNS, rec["id"])),
                vector=rec["embedding"],
                payload={
                    "chunk_key": rec["id"],
                    "kb_id": rec["kb_id"],
                    "doc_id": rec["doc_id"],
                    "source": rec["source"],
                    "page_number": rec["page_number"],
                    "chunk_id": rec["chunk_id"],
                    "parser_mode": rec["parser_mode"],
                    "content": rec["content"],
                },
            )
            for rec in vector_records
        ]
        self._qdrant.upsert(collection_name=collection, points=points)

    async def ingest_document(
        self,
        kb_id: str,
        parsed: ParsedDocument,
        provider: Optional[ProviderConfig] = None,
    ) -> Dict[str, Any]:
        """切分文档并持久化写入知识库（保留每页精确页码）。"""
        doc_id = f"doc_{uuid.uuid4().hex[:10]}"
        now = _now_iso()

        chunk_items: List[Dict[str, Any]] = []
        seq = 0
        for page in parsed.pages:
            pieces = self._splitter.split_text(page.text)
            for piece in pieces:
                cleaned = piece.strip()
                if not cleaned:
                    continue
                chunk_items.append(
                    {
                        "id": f"{doc_id}_{seq}",
                        "kb_id": kb_id,
                        "doc_id": doc_id,
                        "source": parsed.filename,
                        "page_number": page.page_number,
                        "chunk_id": seq,
                        "parser_mode": parsed.parser_mode,
                        "content": cleaned,
                        "embedding": None,
                    }
                )
                seq += 1

        if not chunk_items:
            raise ValueError("文档切分后未生成任何有效文本块")

        embeddings = await self._compute_embeddings(
            [item["content"] for item in chunk_items], provider
        )
        if embeddings and len(embeddings) == len(chunk_items):
            for item, vec in zip(chunk_items, embeddings):
                item["embedding"] = vec

        with self._lock, self._connect() as conn:
            kb_row = conn.execute("SELECT id FROM knowledge_bases WHERE id = ?", (kb_id,)).fetchone()
            if not kb_row:
                conn.execute(
                    """
                    INSERT INTO knowledge_bases (id, name, description, is_demo, created_at, updated_at)
                    VALUES (?, ?, '', 0, ?, ?)
                    """,
                    (kb_id, kb_id, now, now),
                )
            conn.execute(
                """
                INSERT INTO documents (doc_id, kb_id, filename, parser_mode, page_count, chunk_count, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (doc_id, kb_id, parsed.filename, parsed.parser_mode, parsed.page_count, len(chunk_items), now),
            )
            conn.executemany(
                """
                INSERT INTO chunks (id, kb_id, doc_id, source, page_number, chunk_id, parser_mode, content, embedding_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        item["id"],
                        item["kb_id"],
                        item["doc_id"],
                        item["source"],
                        item["page_number"],
                        item["chunk_id"],
                        item["parser_mode"],
                        item["content"],
                        json.dumps(item["embedding"]) if item["embedding"] else None,
                        now,
                    )
                    for item in chunk_items
                ],
            )
            conn.execute("UPDATE knowledge_bases SET updated_at = ? WHERE id = ?", (now, kb_id))
            conn.commit()

        if self._qdrant is not None:
            try:
                await asyncio.to_thread(self._upsert_qdrant_sync, chunk_items)
            except Exception as exc:
                logger.warning(f"同步至 Qdrant Cloud 失败（已本地落库）: {exc}")

        return {
            "doc_id": doc_id,
            "kb_id": kb_id,
            "filename": parsed.filename,
            "parser_mode": parsed.parser_mode,
            "page_count": parsed.page_count,
            "chunk_count": len(chunk_items),
            "created_at": now,
        }

    def _load_kb_chunks_sync(self, kb_id: str) -> List[Dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, doc_id, source, page_number, chunk_id, parser_mode, content, embedding_json
                FROM chunks
                WHERE kb_id = ?
                ORDER BY doc_id, chunk_id
                """,
                (kb_id,),
            ).fetchall()

        results: List[Dict[str, Any]] = []
        for r in rows:
            emb = json.loads(r["embedding_json"]) if r["embedding_json"] else None
            results.append(
                {
                    "id": r["id"],
                    "doc_id": r["doc_id"],
                    "source": r["source"],
                    "page_number": int(r["page_number"]),
                    "chunk_id": int(r["chunk_id"]),
                    "parser_mode": r["parser_mode"],
                    "content": r["content"],
                    "embedding": emb,
                }
            )
        return results

    def _search_qdrant_sync(
        self, kb_id: str, query_vec: List[float], top_k: int
    ) -> List[Dict[str, Any]]:
        if self._qdrant is None or not self._qdrant.collection_exists(settings.qdrant_collection):
            return []
        hits = self._qdrant.query_points(
            collection_name=settings.qdrant_collection,
            query=query_vec,
            query_filter=qdrant_models.Filter(
                must=[
                    qdrant_models.FieldCondition(
                        key="kb_id", match=qdrant_models.MatchValue(value=kb_id)
                    )
                ]
            ),
            limit=top_k,
        ).points
        results: List[Dict[str, Any]] = []
        for hit in hits:
            payload = hit.payload or {}
            results.append(
                {
                    "id": payload.get("chunk_key", str(hit.id)),
                    "doc_id": payload.get("doc_id", ""),
                    "source": payload.get("source", "未知来源"),
                    "page_number": int(payload.get("page_number", 1)),
                    "chunk_id": int(payload.get("chunk_id", 0)),
                    "parser_mode": payload.get("parser_mode", "pymupdf"),
                    "content": payload.get("content", ""),
                    "dense_score": float(hit.score or 0.0),
                }
            )
        return results

    async def search(
        self,
        kb_id: str,
        query: str,
        top_k: int = 5,
        provider: Optional[ProviderConfig] = None,
    ) -> List[Dict[str, Any]]:
        """混合检索：BM25 关键词精确召回 + Dense Embedding 余弦相似度融合。"""
        chunks = await asyncio.to_thread(self._load_kb_chunks_sync, kb_id)
        if not chunks:
            return []

        k = max(1, min(top_k, len(chunks)))
        query_tokens = tokenize_mixed_text(query)
        corpus_tokens = [tokenize_mixed_text(c["content"] + " " + c["source"]) for c in chunks]

        bm25_scores = [0.0] * len(chunks)
        if query_tokens and any(corpus_tokens):
            bm25 = BM25Okapi(corpus_tokens)
            raw_scores = bm25.get_scores(query_tokens)
            max_bm25 = float(max(raw_scores)) if len(raw_scores) > 0 else 0.0
            if max_bm25 > 1e-9:
                bm25_scores = [max(0.0, float(s) / max_bm25) for s in raw_scores]

        # 小样本库（如刚上传 1~2 页 PDF）BM25 IDF 可能退化为 0，用词汇覆盖率补足区分度
        query_token_set = set(query_tokens)
        lexical_scores = [0.0] * len(chunks)
        if query_token_set:
            for idx, doc_tokens in enumerate(corpus_tokens):
                doc_set = set(doc_tokens)
                overlap = len(query_token_set & doc_set)
                lexical_scores[idx] = overlap / len(query_token_set)

        sparse_scores = [
            0.7 * bm25_scores[idx] + 0.3 * lexical_scores[idx]
            if max(bm25_scores) > 1e-9
            else lexical_scores[idx]
            for idx in range(len(chunks))
        ]

        has_local_vectors = any(bool(ch["embedding"]) for ch in chunks)
        query_vec = None
        if has_local_vectors or self._qdrant is not None:
            query_vecs = await self._compute_embeddings([query], provider)
            query_vec = query_vecs[0] if query_vecs else None

        dense_scores = [0.0] * len(chunks)
        chunk_has_dense = [False] * len(chunks)
        has_dense = False
        if query_vec:
            for idx, ch in enumerate(chunks):
                if ch["embedding"] and len(ch["embedding"]) == len(query_vec):
                    has_dense = True
                    chunk_has_dense[idx] = True
                    sim = _cosine_similarity(query_vec, ch["embedding"])
                    dense_scores[idx] = max(0.0, sim)

            if self._qdrant is not None:
                try:
                    qdrant_hits = await asyncio.to_thread(
                        self._search_qdrant_sync, kb_id, query_vec, max(k * 2, 10)
                    )
                    qdrant_map = {h["id"]: h["dense_score"] for h in qdrant_hits}
                    if qdrant_map:
                        has_dense = True
                        for idx, ch in enumerate(chunks):
                            if ch["id"] in qdrant_map:
                                chunk_has_dense[idx] = True
                                dense_scores[idx] = max(dense_scores[idx], max(0.0, qdrant_map[ch["id"]]))
                except Exception as exc:
                    logger.warning(f"Qdrant 查询失败，继续使用本地融合检索: {exc}")

        all_dense = has_dense and all(chunk_has_dense)
        scored: List[tuple[float, Dict[str, Any]]] = []
        for idx, ch in enumerate(chunks):
            if all_dense:
                final_score = 0.65 * dense_scores[idx] + 0.35 * sparse_scores[idx]
            elif has_dense:
                if chunk_has_dense[idx]:
                    # 混合库（如演示库内新增了向量文档）避免高稀疏命中被无向量块反超
                    final_score = max(sparse_scores[idx] * 0.85, 0.65 * dense_scores[idx] + 0.35 * sparse_scores[idx])
                else:
                    final_score = sparse_scores[idx] * 0.85
            else:
                final_score = sparse_scores[idx]
            if not math.isfinite(final_score):
                final_score = 0.0
            scored.append((final_score, ch))

        scored.sort(key=lambda pair: pair[0], reverse=True)

        # 若所有分值均为 0（极短泛问句），至少返回前 k 个基础块兜底，防止检索空结果
        top_items = scored[:k]
        return [
            {
                "chunk_key": ch["id"],
                "doc_id": ch["doc_id"],
                "source": ch["source"],
                "page": ch["page_number"],
                "chunk_id": ch["chunk_id"],
                "parser": ch["parser_mode"],
                "text": ch["content"],
                "score": round(float(score), 4),
                "source_info": f"{ch['source']} · 第 {ch['page_number']} 页",
            }
            for score, ch in top_items
        ]

    def hydrate_from_qdrant_sync(self) -> int:
        """当启用 Qdrant Cloud 且本地 SQLite 因容器重启重置时，从远端集合恢复知识库切片。"""
        if self._qdrant is None:
            return 0
        collection = settings.qdrant_collection
        if not self._qdrant.collection_exists(collection):
            return 0
        self._ensure_qdrant_payload_indexes(collection)

        restored = 0
        offset = None
        now = _now_iso()
        while True:
            points, offset = self._qdrant.scroll(
                collection_name=collection,
                limit=100,
                offset=offset,
                with_payload=True,
                with_vectors=True,
            )
            if not points:
                break

            with self._lock, self._connect() as conn:
                touched_docs: set[str] = set()
                for pt in points:
                    payload = pt.payload or {}
                    chunk_key = payload.get("chunk_key")
                    kb_id = payload.get("kb_id")
                    doc_id = payload.get("doc_id")
                    if not chunk_key or not kb_id or not doc_id:
                        continue
                    touched_docs.add(doc_id)

                    conn.execute(
                        """
                        INSERT OR IGNORE INTO knowledge_bases (id, name, description, is_demo, created_at, updated_at)
                        VALUES (?, ?, '', 0, ?, ?)
                        """,
                        (kb_id, kb_id, now, now),
                    )
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO documents (doc_id, kb_id, filename, parser_mode, page_count, chunk_count, created_at)
                        VALUES (?, ?, ?, ?, 1, 1, ?)
                        """,
                        (
                            doc_id,
                            kb_id,
                            payload.get("source", "cloud_doc.pdf"),
                            payload.get("parser_mode", "pymupdf"),
                            now,
                        ),
                    )
                    vec = pt.vector if isinstance(pt.vector, list) else None
                    cur = conn.execute(
                        """
                        INSERT OR IGNORE INTO chunks (id, kb_id, doc_id, source, page_number, chunk_id, parser_mode, content, embedding_json, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            chunk_key,
                            kb_id,
                            doc_id,
                            payload.get("source", "cloud_doc.pdf"),
                            int(payload.get("page_number", 1)),
                            int(payload.get("chunk_id", 0)),
                            payload.get("parser_mode", "pymupdf"),
                            payload.get("content", ""),
                            json.dumps(vec) if vec else None,
                            now,
                        ),
                    )
                    if cur.rowcount > 0:
                        restored += 1

                # 仅重算本次从 Qdrant 同步涉及的文档统计，避免改动未上云的本地文档
                if touched_docs:
                    placeholders = ", ".join("?" for _ in touched_docs)
                    conn.execute(
                        f"""
                        UPDATE documents
                        SET chunk_count = (SELECT COUNT(*) FROM chunks WHERE chunks.doc_id = documents.doc_id),
                            page_count = COALESCE((SELECT MAX(page_number) FROM chunks WHERE chunks.doc_id = documents.doc_id), 1)
                        WHERE doc_id IN ({placeholders})
                        """,
                        tuple(touched_docs),
                    )
                conn.commit()

            if offset is None:
                break

        if restored:
            logger.info(f"已从 Qdrant Cloud 恢复 {restored} 条知识库切片")
        return restored


rag_store = HybridRAGStore()
