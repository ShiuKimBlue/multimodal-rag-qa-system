import asyncio
from dataclasses import dataclass
import io
import json
import time
from typing import Awaitable, Callable, List, Optional
import zipfile

import httpx
import pymupdf
from loguru import logger

from core.http_utils import download_bytes_with_limit, parse_json_response
from core.security import validate_external_url


MAX_MINERU_ZIP_BYTES = 50 * 1024 * 1024  # 50MB 结果压缩包上限
MAX_MINERU_MEMBER_BYTES = 20 * 1024 * 1024  # 20MB 单文本解压上限


def _read_zip_member_bounded(zf: zipfile.ZipFile, member_name: str, limit: int) -> bytes:
    """限制真实解压输出字节数，避免 ZIP 头伪造 file_size 导致压缩炸弹 OOM。"""
    with zf.open(member_name) as fp:
        data = fp.read(limit + 1)
    if len(data) > limit:
        raise ValueError("MinerU 解析结果单文本体积过大，超出安全限制。")
    return data


ProgressCallback = Callable[[str, int, str], Awaitable[None]]


@dataclass
class ParsedPage:
    page_number: int
    text: str


@dataclass
class ParsedDocument:
    filename: str
    parser_mode: str
    page_count: int
    pages: List[ParsedPage]


def _parse_with_pymupdf_sync(pdf_bytes: bytes, filename: str) -> ParsedDocument:
    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except (pymupdf.FileDataError, RuntimeError) as exc:
        raise ValueError("无法打开该 PDF，文件可能已损坏或格式不受支持。") from exc
    try:
        if getattr(doc, "needs_pass", False):
            raise ValueError("该 PDF 已加密受密码保护，请先解除密码后再上传。")
        page_count = len(doc)
        pages: List[ParsedPage] = []
        for idx, page in enumerate(doc, start=1):
            text = (page.get_text("text") or "").strip()
            if text:
                pages.append(ParsedPage(page_number=idx, text=text))
    except (pymupdf.FileDataError, RuntimeError) as exc:
        raise ValueError("PDF 页面文本解析失败，文件可能已损坏。") from exc
    finally:
        doc.close()

    if not pages:
        raise ValueError(
            "未检测到内嵌文本层，该 PDF 可能是扫描件或纯图片文档，请切换为「MinerU v4 高精度解析」后重试。"
        )

    return ParsedDocument(
        filename=filename,
        parser_mode="pymupdf",
        page_count=page_count,
        pages=pages,
    )


def _count_pdf_pages_sync(pdf_bytes: bytes) -> int:
    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
        try:
            return len(doc)
        finally:
            doc.close()
    except Exception:
        return 1


def _extract_pages_from_mineru_zip(zip_bytes: bytes, fallback_page_count: int) -> List[ParsedPage]:
    """优先从 MinerU 输出 ZIP 的 content_list.json 按页提取文本，回退至 Markdown。"""
    pages_map: dict[int, list[str]] = {}
    markdown_fallback = ""

    try:
        zf = zipfile.ZipFile(io.BytesIO(zip_bytes))
    except zipfile.BadZipFile as exc:
        raise ValueError("MinerU 返回的结果压缩包已损坏，请稍后重试。") from exc

    with zf:
        names = zf.namelist()
        content_list_files = [n for n in names if n.endswith("_content_list.json") or n.endswith("content_list.json")]
        md_files = [n for n in names if n.endswith(".md")]

        if content_list_files:
            raw_json = _read_zip_member_bounded(
                zf, content_list_files[0], MAX_MINERU_MEMBER_BYTES
            ).decode("utf-8", errors="ignore")
            try:
                items = json.loads(raw_json)
            except json.JSONDecodeError as exc:
                raise ValueError("MinerU 解析结果 JSON 格式无效。") from exc
            if isinstance(items, list):
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    raw_idx = item.get("page_idx", 0)
                    try:
                        page_num = (int(raw_idx) if raw_idx is not None else 0) + 1
                    except (TypeError, ValueError):
                        page_num = 1
                    page_num = max(1, page_num)
                    parts: list[str] = []
                    for key in ("text", "table_body"):
                        val = item.get(key)
                        if isinstance(val, str) and val.strip():
                            parts.append(val.strip())
                    for list_key in ("image_caption", "img_caption", "table_caption"):
                        val = item.get(list_key)
                        if isinstance(val, list):
                            joined = " ".join(str(x).strip() for x in val if str(x).strip())
                            if joined:
                                parts.append(joined)
                    if parts:
                        pages_map.setdefault(page_num, []).append("\n".join(parts))

        if not pages_map and md_files:
            # 优先选体积最大的主 Markdown
            main_md = max(md_files, key=lambda n: zf.getinfo(n).file_size)
            markdown_fallback = (
                _read_zip_member_bounded(zf, main_md, MAX_MINERU_MEMBER_BYTES)
                .decode("utf-8", errors="ignore")
                .strip()
            )

    if pages_map:
        return [
            ParsedPage(page_number=page_num, text="\n\n".join(chunks))
            for page_num, chunks in sorted(pages_map.items())
            if "\n\n".join(chunks).strip()
        ]

    if markdown_fallback:
        return [ParsedPage(page_number=1, text=markdown_fallback)]

    raise ValueError(f"MinerU 解析压缩包内未找到可用文本内容（共 {fallback_page_count} 页）")


async def _parse_with_mineru_v4(
    pdf_bytes: bytes,
    filename: str,
    api_key: str,
    base_url: str,
    on_progress: Optional[ProgressCallback] = None,
) -> ParsedDocument:
    if not api_key:
        raise ValueError("使用 MinerU v4 高精度解析需要先在「设置」中填写 MinerU API Token。")

    page_count = await asyncio.to_thread(_count_pdf_pages_sync, pdf_bytes)
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    base = base_url.rstrip("/")

    if on_progress:
        await on_progress("parsing", 20, "正在向 MinerU v4 申请上传通道...")

    async with httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=15.0)) as client:
        init_res = await client.post(
            f"{base}/api/v4/file-urls/batch",
            headers=headers,
            json={
                "files": [
                    {
                        "name": filename,
                        "data_id": f"doc_{int(time.time() * 1000)}",
                        "is_ocr": True,
                        "enable_formula": True,
                        "enable_table": True,
                    }
                ],
                "model_version": "vlm",
            },
        )
        if init_res.status_code in (401, 403):
            raise ValueError("MinerU API Token 无效或已过期，请检查「模型与 OCR/ASR -> PDF & 向量」设置。")
        if init_res.status_code != 200:
            logger.warning(f"MinerU 申请上传链接失败: status={init_res.status_code}")
            raise RuntimeError(f"MinerU 申请上传链接失败 (HTTP {init_res.status_code})，请稍后重试。")

        init_json = parse_json_response(init_res, "MinerU")
        if init_json.get("code") != 0:
            raise RuntimeError(f"MinerU 接口返回错误: {init_json.get('msg', '未知错误')}")

        data_obj = init_json.get("data") or {}
        batch_id = data_obj.get("batch_id")
        upload_urls = data_obj.get("file_urls") or []
        if not batch_id or not upload_urls:
            raise RuntimeError("MinerU 未返回可用的预签名上传地址")

        safe_upload_url = validate_external_url(upload_urls[0], label="MinerU 预签名上传地址")
        if on_progress:
            await on_progress("parsing", 35, "正在上传 PDF 至 MinerU 云端解析队列...")

        # 预签名 PUT 禁止附带 Authorization 或多余 Content-Type 头，防止签名校验 403
        put_res = await client.put(safe_upload_url, content=pdf_bytes)
        if put_res.status_code not in (200, 201):
            logger.warning(f"MinerU 文件上传失败: status={put_res.status_code}")
            raise RuntimeError(f"MinerU 文件上传失败 (HTTP {put_res.status_code})")

        poll_url = f"{base}/api/v4/extract-results/batch/{batch_id}"
        deadline = time.monotonic() + 180.0
        zip_url = ""
        done_without_url = False
        poll_tick = 0

        while time.monotonic() < deadline:
            await asyncio.sleep(2.5)
            poll_tick += 1
            poll_res = await client.get(poll_url, headers={"Authorization": f"Bearer {api_key}"})
            if poll_res.status_code in (401, 403):
                raise ValueError("MinerU API Token 无效或无权查询解析结果。")
            if poll_res.status_code == 404:
                raise RuntimeError("MinerU 解析任务不存在或已过期，请重新上传。")
            if poll_res.status_code != 200:
                continue
            poll_json = parse_json_response(poll_res, "MinerU")
            if poll_json.get("code") != 0:
                msg = poll_json.get("msg") or "查询状态异常"
                raise RuntimeError(f"MinerU 任务查询失败: {msg}")
            results = (poll_json.get("data") or {}).get("extract_result") or []
            if not results:
                continue
            item = results[0]
            state = item.get("state", "")
            if state == "done":
                zip_url = str(item.get("full_zip_url") or "").strip()
                if not zip_url:
                    done_without_url = True
                break
            if state in ("failed", "error"):
                raise RuntimeError(f"MinerU 解析失败: {item.get('err_msg', '未知错误')}")

            if on_progress:
                pct = min(65, 40 + poll_tick * 2)
                await on_progress("parsing", pct, f"MinerU v4 正在深度解析文档（状态: {state}）...")

        if done_without_url:
            raise RuntimeError("MinerU 解析已完成但未返回结果下载地址，请稍后重试。")
        if not zip_url:
            raise TimeoutError("MinerU v4 解析超时（超过 180 秒），请稍后重试或改用 PyMuPDF 模式。")

        safe_zip_url = validate_external_url(zip_url, label="MinerU 解析结果地址")
        if on_progress:
            await on_progress("parsing", 70, "正在下载并提取 MinerU 结构化结果...")

        zip_bytes = await download_bytes_with_limit(
            client, safe_zip_url, MAX_MINERU_ZIP_BYTES, "MinerU 解析结果压缩包"
        )

    pages = await asyncio.to_thread(_extract_pages_from_mineru_zip, zip_bytes, page_count)
    return ParsedDocument(
        filename=filename,
        parser_mode="mineru",
        page_count=max(page_count, len(pages)),
        pages=pages,
    )


async def parse_pdf_document(
    pdf_bytes: bytes,
    filename: str,
    parser_mode: str = "pymupdf",
    mineru_api_key: str = "",
    mineru_base_url: str = "https://mineru.net",
    on_progress: Optional[ProgressCallback] = None,
) -> ParsedDocument:
    """统一 PDF 解析入口：支持 PyMuPDF 快通道与 MinerU v4 高精度通道。"""
    mode = (parser_mode or "pymupdf").strip().lower()
    if mode == "mineru":
        logger.info(f"使用 MinerU v4 解析 PDF: {filename} ({len(pdf_bytes)} bytes)")
        return await _parse_with_mineru_v4(
            pdf_bytes=pdf_bytes,
            filename=filename,
            api_key=mineru_api_key,
            base_url=mineru_base_url,
            on_progress=on_progress,
        )

    logger.info(f"使用 PyMuPDF 解析 PDF: {filename} ({len(pdf_bytes)} bytes)")
    if on_progress:
        await on_progress("parsing", 35, "正在通过 PyMuPDF 提取页面文本与页码...")
    return await asyncio.to_thread(_parse_with_pymupdf_sync, pdf_bytes, filename)
