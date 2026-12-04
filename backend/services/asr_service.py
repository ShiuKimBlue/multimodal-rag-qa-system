import base64
from pathlib import Path
from typing import Dict

from loguru import logger
from openai import AsyncOpenAI

from core.security import ProviderConfig


ALLOWED_AUDIO_MIME: Dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".webm": "audio/webm",
}

MAX_AUDIO_BYTES = 15 * 1024 * 1024  # 15MB 上限，保障 Render 512MB 容器稳定性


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


async def transcribe_audio_with_qwen_asr(
    audio_bytes: bytes,
    filename: str,
    provider: ProviderConfig,
) -> Dict[str, str]:
    """使用 Qwen3-ASR（OpenAI 兼容 input_audio 接口，支持阿里云百炼或中转站）执行普通话/粤语混合语音转写。"""
    if not provider.asr_api_key:
        raise ValueError(
            "语音识别需要 Qwen3-ASR API Key（阿里云百炼或兼容中转站），请点击右上角「设置」填写，或配置后端 ASR_API_KEY。"
        )

    if not audio_bytes:
        raise ValueError("音频文件为空")

    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise ValueError("音频文件过大（超过 15MB 限制），请裁短后重试。")

    ext = Path(filename or "audio.mp3").suffix.lower()
    mime = ALLOWED_AUDIO_MIME.get(ext)
    if not mime:
        raise ValueError(
            f"不支持的音频格式 {ext or '(未知)'}，支持格式：{', '.join(sorted(ALLOWED_AUDIO_MIME.keys()))}"
        )

    b64_data = base64.b64encode(audio_bytes).decode("ascii")
    data_url = f"data:{mime};base64,{b64_data}"

    client = AsyncOpenAI(
        api_key=provider.asr_api_key,
        base_url=provider.asr_base_url,
        timeout=60.0,
    )

    messages = [
        {
            "role": "user",
            "content": [
                {
                    "type": "input_audio",
                    "input_audio": {"data": data_url},
                }
            ],
        }
    ]

    logger.info(f"调用 Qwen3-ASR 转写音频: {filename} ({len(audio_bytes)} bytes, model={provider.asr_model})")

    try:
        response = await client.chat.completions.create(
            model=provider.asr_model,
            messages=messages,
            stream=False,
            extra_body={"asr_options": {"enable_itn": True}},
        )
    except Exception as exc:
        # 部分兼容网关不支持 extra_body 中的 asr_options，降级重试标准调用
        err_text = str(exc).lower()
        if "extra_body" in err_text or "asr_options" in err_text or "unknown" in err_text:
            response = await client.chat.completions.create(
                model=provider.asr_model,
                messages=messages,
                stream=False,
            )
        else:
            raise

    raw_content = response.choices[0].message.content if response.choices else ""
    transcription = _extract_text_from_completion(raw_content)
    if not transcription:
        raise RuntimeError("Qwen3-ASR 未返回有效转写文本，请确认音频包含清晰人声或检查模型名称。")

    return {
        "filename": filename,
        "transcription": transcription,
        "model": provider.asr_model,
        "format": ext,
    }
