import asyncio
import base64
import json
from pathlib import Path
import time
from typing import Any, Dict, List, Tuple
from urllib.parse import urlparse
import uuid

import httpx
from loguru import logger
from openai import AsyncOpenAI

from core.http_utils import (
    build_no_redirect_http_client,
    close_async_clients,
    download_bytes_with_limit,
    parse_json_response,
)
from core.security import ProviderConfig, validate_external_url


ALLOWED_AUDIO_MIME: Dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".webm": "audio/webm",
}

MAX_AUDIO_BYTES = 25 * 1024 * 1024  # 25MB 上限，保障 Render 512MB 容器内存稳定
MAX_ASR_RESULT_BYTES = 20 * 1024 * 1024  # 20MB 异步转写 JSON 下载上限
DIARIZE_POLL_TIMEOUT_SEC = 120.0
DIARIZE_POLL_INTERVAL_SEC = 1.5


def _extract_text_from_completion(content: object) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("text"):
                parts.append(str(item["text"]))
        return "\n".join(parts).strip()
    return str(content or "").strip()


def _validate_audio_input(
    audio_bytes: bytes, filename: str, provider: ProviderConfig
) -> Tuple[str, str]:
    if not provider.asr_api_key:
        raise ValueError(
            "语音识别需要 Qwen3-ASR / Fun-ASR API Key（阿里云百炼或兼容中转站），请点击「模型与 OCR/ASR」填写，或配置后端 ASR_API_KEY。"
        )
    if not audio_bytes:
        raise ValueError("音频文件为空")
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise ValueError("音频文件过大（超过 25MB 限制），请裁短或压缩后重试。")

    ext = Path(filename or "audio.mp3").suffix.lower()
    mime = ALLOWED_AUDIO_MIME.get(ext)
    if not mime:
        raise ValueError(
            f"不支持的音频格式 {ext or '(未知)'}，支持格式：{', '.join(sorted(ALLOWED_AUDIO_MIME.keys()))}"
        )
    return ext, mime


def _resolve_dashscope_origin(asr_base_url: str) -> str:
    parsed = urlparse((asr_base_url or "").strip() or "https://dashscope.aliyuncs.com")
    host = parsed.netloc.lower()
    if host.endswith("dashscope-intl.aliyuncs.com"):
        return "https://dashscope-intl.aliyuncs.com"
    if host.endswith("dashscope.aliyuncs.com"):
        return "https://dashscope.aliyuncs.com"
    scheme = parsed.scheme or "https"
    return f"{scheme}://{parsed.netloc}".rstrip("/")


def format_ms_timestamp(ms: int) -> str:
    total_sec = max(0, int(ms) // 1000)
    minutes, seconds = divmod(total_sec, 60)
    return f"{minutes:02d}:{seconds:02d}"


def _parse_diarized_transcript(
    payload: Dict[str, Any],
) -> Tuple[List[Dict[str, Any]], List[str], str]:
    """解析 DashScope 异步转写结果，合并同说话人相邻语句并生成可读时间轴文本。"""
    raw_sentences: List[Dict[str, Any]] = []
    fallback_texts: List[str] = []

    transcripts = payload.get("transcripts")
    if isinstance(transcripts, list):
        for tr in transcripts:
            if not isinstance(tr, dict):
                continue
            if tr.get("text"):
                fallback_texts.append(str(tr["text"]).strip())
            sents = tr.get("sentences")
            if isinstance(sents, list):
                raw_sentences.extend(s for s in sents if isinstance(s, dict))

    if not raw_sentences and isinstance(payload.get("sentence_info"), list):
        raw_sentences.extend(s for s in payload["sentence_info"] if isinstance(s, dict))

    if not raw_sentences and not fallback_texts:
        raise RuntimeError("说话人分离转写结果为空，请确认音频包含清晰单声道人声。")

    if not raw_sentences:
        joined = "\n".join(t for t in fallback_texts if t).strip()
        seg = {
            "speaker_id": 0,
            "speaker_label": "说话人 1",
            "begin_ms": 0,
            "end_ms": 0,
            "text": joined,
        }
        return [seg], ["说话人 1"], f"[00:00] 说话人 1：{joined}"

    raw_sentences = sorted(
        raw_sentences,
        key=lambda s: (
            max(0, int(float(s.get("begin_time") or 0))),
            max(0, int(float(s.get("end_time") or 0))),
        ),
    )

    speaker_map: Dict[Any, Tuple[int, str]] = {}
    coalesced: List[Dict[str, Any]] = []

    for sent in raw_sentences:
        text = str(sent.get("text") or sent.get("sentence") or "").strip()
        if not text:
            continue
        raw_spk = sent.get("speaker_id")
        spk_key = "0" if raw_spk is None else str(raw_spk)
        if spk_key not in speaker_map:
            seq_idx = len(speaker_map)
            speaker_map[spk_key] = (seq_idx, f"说话人 {seq_idx + 1}")
        spk_idx, spk_label = speaker_map[spk_key]

        begin_ms = max(0, int(float(sent.get("begin_time") or 0)))
        end_ms = max(begin_ms, int(float(sent.get("end_time") or begin_ms)))

        if (
            coalesced
            and coalesced[-1]["speaker_id"] == spk_idx
            and (begin_ms - coalesced[-1]["end_ms"]) <= 2000
            and len(coalesced[-1]["text"]) + len(text) <= 240
        ):
            prev_text = coalesced[-1]["text"]
            sep = "" if prev_text.endswith(("。", "！", "？", "，", ".", "!", "?", ",")) else " "
            coalesced[-1]["text"] = f"{prev_text}{sep}{text}"
            coalesced[-1]["end_ms"] = max(coalesced[-1]["end_ms"], end_ms)
        else:
            coalesced.append(
                {
                    "speaker_id": spk_idx,
                    "speaker_label": spk_label,
                    "begin_ms": begin_ms,
                    "end_ms": end_ms,
                    "text": text,
                }
            )

    if not coalesced:
        raise RuntimeError("未能从音频中识别出有效对话语句。")

    speakers = [label for _, label in speaker_map.values()]
    formatted_lines = [
        f"[{format_ms_timestamp(seg['begin_ms'])} - {format_ms_timestamp(seg['end_ms'])}] {seg['speaker_label']}：{seg['text']}"
        for seg in coalesced
    ]
    return coalesced, speakers, "\n".join(formatted_lines)


async def _upload_audio_to_dashscope_oss(
    client: httpx.AsyncClient,
    dashscope_origin: str,
    api_key: str,
    model_name: str,
    audio_bytes: bytes,
    ext: str,
    mime: str,
) -> str:
    policy_res = await client.get(
        f"{dashscope_origin}/api/v1/uploads",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        params={"action": "getPolicy", "model": model_name},
    )
    if policy_res.status_code in (404, 405):
        raise ValueError(
            "说话人分离模式需使用阿里云百炼官方 DashScope 接口与 Key，当前网关不支持异步文件上传。"
        )
    if policy_res.status_code in (401, 403):
        raise ValueError("ASR API Key 无效或已过期，请检查「模型与 OCR/ASR -> 语音识别」设置。")
    if policy_res.status_code != 200:
        logger.warning(f"DashScope getPolicy 失败: status={policy_res.status_code}")
        raise RuntimeError(f"获取百炼临时上传凭证失败 (HTTP {policy_res.status_code})，请稍后重试。")

    policy_body = parse_json_response(policy_res, "百炼上传凭证接口")
    data = policy_body.get("data") or {}
    upload_host = str(data.get("upload_host") or "").strip()
    upload_dir = str(data.get("upload_dir") or "").strip().strip("/")
    if not upload_host or not upload_dir:
        logger.warning(f"DashScope 上传凭证缺失字段: keys={sorted(data.keys())}")
        raise RuntimeError("DashScope 返回的上传凭证缺少必要字段，请检查百炼服务状态或稍后重试。")

    oss_post_url = validate_external_url(upload_host, label="百炼临时存储地址").rstrip("/")

    safe_filename = f"{uuid.uuid4().hex[:10]}{ext}"
    object_key = f"{upload_dir}/{safe_filename}"

    # OSS PostObject 表单要求 file 字段位于最后，且直传 OSS 不应附带 DashScope Authorization 头
    form_fields: List[Tuple[str, Tuple[None, str] | Tuple[str, bytes, str]]] = [
        ("OSSAccessKeyId", (None, str(data.get("oss_access_key_id", "")))),
        ("Signature", (None, str(data.get("signature", "")))),
        ("policy", (None, str(data.get("policy", "")))),
    ]
    if data.get("x_oss_object_acl") is not None:
        form_fields.append(("x-oss-object-acl", (None, str(data["x_oss_object_acl"]))))
    if data.get("x_oss_forbid_overwrite") is not None:
        form_fields.append(("x-oss-forbid-overwrite", (None, str(data["x_oss_forbid_overwrite"]))))
    form_fields.extend(
        [
            ("key", (None, object_key)),
            ("success_action_status", (None, "200")),
            ("file", (safe_filename, audio_bytes, mime)),
        ]
    )

    oss_res = await client.post(oss_post_url, files=form_fields)
    if oss_res.status_code not in (200, 204):
        logger.warning(f"上传音频至百炼临时 OSS 失败: status={oss_res.status_code}")
        raise RuntimeError(f"音频上传至临时存储失败 (HTTP {oss_res.status_code})，请稍后重试。")

    return f"oss://{object_key}"


def _encode_audio_data_url(audio_bytes: bytes, mime: str) -> str:
    return f"data:{mime};base64,{base64.b64encode(audio_bytes).decode('ascii')}"


async def transcribe_audio_with_qwen_asr(
    audio_bytes: bytes,
    filename: str,
    provider: ProviderConfig,
) -> Dict[str, Any]:
    """使用 Qwen3-ASR（OpenAI 兼容 input_audio 接口，支持阿里云百炼或中转站）执行普通话/粤语混合语音转写。"""
    ext, mime = _validate_audio_input(audio_bytes, filename, provider)

    messages = [
        {
            "role": "user",
            "content": [
                {
                    "type": "input_audio",
                    "input_audio": {"data": _encode_audio_data_url(audio_bytes, mime)},
                }
            ],
        }
    ]
    audio_size = len(audio_bytes)
    del audio_bytes

    http_client = build_no_redirect_http_client(60.0)
    client = AsyncOpenAI(
        api_key=provider.asr_api_key,
        base_url=provider.asr_base_url,
        timeout=60.0,
        http_client=http_client,
    )

    logger.info(f"调用 Qwen3-ASR 转写音频: {filename} ({audio_size} bytes, model={provider.asr_model})")

    try:
        try:
            response = await client.chat.completions.create(
                model=provider.asr_model,
                messages=messages,
                stream=False,
                extra_body={"asr_options": {"enable_itn": True}},
            )
        except Exception as exc:
            # 仅针对明确不支持 extra_body/asr_options 参数的兼容网关降级重试
            err_text = str(exc).lower()
            if any(
                marker in err_text
                for marker in (
                    "extra_body",
                    "asr_options",
                    "unrecognized request argument",
                    "additional_properties",
                )
            ):
                response = await client.chat.completions.create(
                    model=provider.asr_model,
                    messages=messages,
                    stream=False,
                )
            else:
                raise
    finally:
        await close_async_clients(client, http_client)

    raw_content = response.choices[0].message.content if response.choices else ""
    transcription = _extract_text_from_completion(raw_content)
    if not transcription:
        raise RuntimeError("Qwen3-ASR 未返回有效转写文本，请确认音频包含清晰人声或检查模型名称。")

    return {
        "filename": filename,
        "transcription": transcription,
        "model": provider.asr_model,
        "format": ext,
        "diarized": False,
        "speakers": [],
        "segments": [],
    }


async def transcribe_audio_with_diarization(
    audio_bytes: bytes,
    filename: str,
    provider: ProviderConfig,
    speaker_count: int = 0,
) -> Dict[str, Any]:
    """使用百炼 Fun-ASR / Paraformer 异步任务与临时 OSS 凭证完成多说话人分离转写。"""
    ext, mime = _validate_audio_input(audio_bytes, filename, provider)
    dashscope_origin = _resolve_dashscope_origin(provider.asr_base_url)

    configured_model = (provider.asr_model or "").strip()
    if configured_model.startswith(("fun-asr", "paraformer")):
        diarize_model = configured_model
    else:
        diarize_model = "fun-asr"

    logger.info(
        f"调用 {diarize_model} 说话人分离转写: {filename} ({len(audio_bytes)} bytes, speaker_count={speaker_count or 'auto'})"
    )

    async with httpx.AsyncClient(timeout=60.0) as client:
        oss_url = await _upload_audio_to_dashscope_oss(
            client=client,
            dashscope_origin=dashscope_origin,
            api_key=provider.asr_api_key,
            model_name=diarize_model,
            audio_bytes=audio_bytes,
            ext=ext,
            mime=mime,
        )

        parameters: Dict[str, Any] = {"diarization_enabled": True}
        if 2 <= speaker_count <= 100:
            parameters["speaker_count"] = speaker_count

        submit_res = await client.post(
            f"{dashscope_origin}/api/v1/services/audio/asr/transcription",
            headers={
                "Authorization": f"Bearer {provider.asr_api_key}",
                "Content-Type": "application/json",
                "X-DashScope-Async": "enable",
                "X-DashScope-OssResourceResolve": "enable",
            },
            json={
                "model": diarize_model,
                "input": {"file_urls": [oss_url]},
                "parameters": parameters,
            },
        )
        if submit_res.status_code in (401, 403):
            raise ValueError("ASR API Key 无效或无权提交说话人分离任务，请检查语音识别设置。")
        if submit_res.status_code in (404, 405):
            raise ValueError(
                "当前 ASR 网关不支持异步说话人分离接口，请在「模型与 OCR/ASR」填写阿里云百炼地址或关闭「分离说话人」。"
            )
        if submit_res.status_code != 200:
            logger.warning(f"提交说话人分离任务失败: status={submit_res.status_code}")
            raise RuntimeError(f"提交说话人分离任务失败 (HTTP {submit_res.status_code})，请稍后重试。")

        submit_body = parse_json_response(submit_res, "百炼异步转写提交接口")
        task_id = str((submit_body.get("output") or {}).get("task_id") or "").strip()
        if not task_id:
            logger.warning(f"百炼未返回有效任务 ID: code={submit_body.get('code')}")
            raise RuntimeError("百炼未返回有效的转写任务 ID，请稍后重试。")

        deadline = time.monotonic() + DIARIZE_POLL_TIMEOUT_SEC
        transcription_url = ""
        inline_output: Dict[str, Any] | None = None

        while time.monotonic() < deadline:
            poll_res = await client.get(
                f"{dashscope_origin}/api/v1/tasks/{task_id}",
                headers={"Authorization": f"Bearer {provider.asr_api_key}"},
            )
            if poll_res.status_code in (401, 403):
                raise ValueError("ASR API Key 无效或无权访问该异步任务，请检查语音识别设置。")
            if poll_res.status_code != 200:
                logger.warning(f"查询转写任务失败: status={poll_res.status_code}, task_id={task_id}")
                raise RuntimeError(f"查询语音转写任务失败 (HTTP {poll_res.status_code})，请稍后重试。")

            poll_body = parse_json_response(poll_res, "百炼转写任务查询接口")
            output = poll_body.get("output") or {}
            status = str(output.get("task_status") or "").upper()

            if status == "SUCCEEDED":
                results = output.get("results")
                if isinstance(results, list) and results and isinstance(results[0], dict):
                    first_res = results[0]
                    if str(first_res.get("subtask_status") or "").upper() == "FAILED":
                        sub_msg = first_res.get("message") or first_res.get("code") or "音频转写子任务失败"
                        raise RuntimeError(f"说话人分离转写失败: {sub_msg}")
                    transcription_url = str(first_res.get("transcription_url") or "").strip()
                if not transcription_url and output.get("transcription_url"):
                    transcription_url = str(output["transcription_url"]).strip()
                if not transcription_url and (output.get("transcripts") or output.get("sentence_info")):
                    inline_output = output
                if not transcription_url and inline_output is None:
                    raise RuntimeError("说话人分离任务已完成，但百炼未返回有效转写结果，请稍后重试。")
                break

            if status in ("FAILED", "CANCELED"):
                err_msg = output.get("message") or poll_body.get("message") or "任务处理失败"
                raise RuntimeError(f"说话人分离转写失败: {err_msg}")

            await asyncio.sleep(DIARIZE_POLL_INTERVAL_SEC)

        if not transcription_url and inline_output is None:
            raise TimeoutError("说话人分离转写超时，请尝试较短音频或稍后重试。")

        if inline_output is not None:
            result_json = inline_output
        else:
            safe_result_url = validate_external_url(transcription_url, label="转写结果下载地址")
            # 下载签名 JSON 结果时不附带 DashScope Authorization 头且限制最大字节防止 OOM
            raw_json_bytes = await download_bytes_with_limit(
                client, safe_result_url, MAX_ASR_RESULT_BYTES, "语音转写结果 JSON"
            )
            try:
                result_json = json.loads(raw_json_bytes.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise RuntimeError("转写结果 JSON 解析失败，上游返回内容格式异常。") from exc

    segments, speakers, formatted_text = _parse_diarized_transcript(result_json)
    return {
        "filename": filename,
        "transcription": formatted_text,
        "model": diarize_model,
        "format": ext,
        "diarized": True,
        "speakers": speakers,
        "segments": segments,
    }
