import {
  DocumentInfo,
  HealthStatus,
  KnowledgeBaseInfo,
  PdfParserMode,
  ReferenceItem,
  SpeakerSegment,
  UserProviderSettings,
} from '../types';

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000'
).replace(/\/+$/, '');

function buildProviderHeaders(settings?: UserProviderSettings): Record<string, string> {
  if (!settings) return {};
  const headers: Record<string, string> = {};
  const customLlmKey = settings.llmApiKey.trim();
  if (customLlmKey) {
    headers['X-LLM-Api-Key'] = customLlmKey;
    if (settings.llmBaseUrl.trim()) headers['X-LLM-Base-Url'] = settings.llmBaseUrl.trim();
    if (settings.llmModel.trim()) headers['X-LLM-Model'] = settings.llmModel.trim();
  }
  if (settings.embeddingApiKey.trim()) headers['X-Embedding-Api-Key'] = settings.embeddingApiKey.trim();
  if (settings.embeddingBaseUrl.trim()) headers['X-Embedding-Base-Url'] = settings.embeddingBaseUrl.trim();
  if (settings.embeddingModel.trim()) headers['X-Embedding-Model'] = settings.embeddingModel.trim();
  if (settings.asrApiKey.trim()) headers['X-Asr-Api-Key'] = settings.asrApiKey.trim();
  if (settings.asrBaseUrl.trim()) headers['X-Asr-Base-Url'] = settings.asrBaseUrl.trim();
  if (settings.asrModel.trim()) headers['X-Asr-Model'] = settings.asrModel.trim();
  if (settings.mineruApiKey.trim()) headers['X-MinerU-Api-Key'] = settings.mineruApiKey.trim();
  if (settings.mineruBaseUrl.trim()) headers['X-MinerU-Base-Url'] = settings.mineruBaseUrl.trim();
  return headers;
}

async function extractHttpError(res: Response, fallback: string): Promise<string> {
  try {
    const raw = (await res.text()).trim();
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw) as { detail?: unknown; message?: unknown };
      if (typeof parsed.detail === 'string' && parsed.detail.trim()) return parsed.detail.trim();
      if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    } catch {
      // 非 JSON 响应直接返回原始文本（如 502 网关页）
    }
    return raw.slice(0, 300);
  } catch {
    return fallback;
  }
}

export interface ChatStreamRequest {
  message: string;
  images?: string[];
  audio_transcriptions?: Array<{ filename: string; transcription: string }>;
  history: Array<{
    role: 'user' | 'assistant';
    content: string;
    images?: string[];
    audio_transcriptions?: Array<{ filename: string; transcription: string }>;
  }>;
  kb_id: string;
  model: string;
  thread_id: string;
  top_k?: number;
}

export type ChatStreamEvent =
  | { type: 'status'; stage: string; message: string }
  | { type: 'retrieval_done'; retrieved_count: number; sources: ReferenceItem[] }
  | { type: 'content_delta'; content: string }
  | {
      type: 'message_complete';
      full_content: string;
      references: ReferenceItem[];
      retrieved_count?: number;
    }
  | { type: 'error'; error: string };

export type PdfUploadEvent =
  | { type: 'progress'; step: string; progress: number; message: string }
  | { type: 'complete'; document: DocumentInfo; kb_id: string }
  | { type: 'error'; error: string };

async function* parseSseStream<T>(response: Response): AsyncGenerator<T, void, unknown> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('响应流不可读');
  }
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          yield JSON.parse(payload) as T;
        } catch {
          // 忽略非 JSON 心跳或注释行
        }
      }
    }

    const trailing = buffer.trim();
    if (trailing.startsWith('data:')) {
      const payload = trailing.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try {
          yield JSON.parse(payload) as T;
        } catch {
          // ignore
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export const apiClient = {
  async health(signal?: AbortSignal): Promise<HealthStatus> {
    const res = await fetch(`${API_BASE_URL}/api/health`, { signal });
    if (!res.ok) {
      throw new Error(`健康检查失败 (${res.status})`);
    }
    return res.json();
  },

  async listKnowledgeBases(): Promise<KnowledgeBaseInfo[]> {
    const res = await fetch(`${API_BASE_URL}/api/knowledge-bases`);
    if (!res.ok) throw new Error(`获取知识库列表失败 (${res.status})`);
    const data = await res.json();
    return data.knowledge_bases || [];
  },

  async createKnowledgeBase(payload: {
    id?: string;
    name: string;
    description: string;
  }): Promise<KnowledgeBaseInfo> {
    const res = await fetch(`${API_BASE_URL}/api/knowledge-bases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await extractHttpError(res, `创建知识库失败 (${res.status})`));
    }
    return res.json();
  },

  async listDocuments(kbId: string): Promise<DocumentInfo[]> {
    const res = await fetch(
      `${API_BASE_URL}/api/knowledge-bases/${encodeURIComponent(kbId)}/documents`
    );
    if (!res.ok) throw new Error(`获取文档列表失败 (${res.status})`);
    const data = await res.json();
    return data.documents || [];
  },

  async deleteDocument(kbId: string, docId: string): Promise<void> {
    const res = await fetch(
      `${API_BASE_URL}/api/knowledge-bases/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) {
      throw new Error(await extractHttpError(res, `删除文档失败 (${res.status})`));
    }
  },

  async deleteKnowledgeBase(kbId: string): Promise<void> {
    const res = await fetch(
      `${API_BASE_URL}/api/knowledge-bases/${encodeURIComponent(kbId)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) {
      throw new Error(await extractHttpError(res, `删除知识库失败 (${res.status})`));
    }
  },

  async *uploadPdfStream(
    file: File,
    kbId: string,
    parserMode: PdfParserMode,
    settings?: UserProviderSettings,
    signal?: AbortSignal
  ): AsyncGenerator<PdfUploadEvent, void, unknown> {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('kb_id', kbId);
    formData.append('parser_mode', parserMode);

    const res = await fetch(`${API_BASE_URL}/api/pdfs/upload`, {
      method: 'POST',
      headers: buildProviderHeaders(settings),
      body: formData,
      signal,
    });

    if (!res.ok) {
      throw new Error(await extractHttpError(res, `PDF 上传失败 (${res.status})`));
    }

    for await (const event of parseSseStream<PdfUploadEvent>(res)) {
      yield event;
    }
  },

  async transcribeAudio(
    file: File,
    settings?: UserProviderSettings,
    options?: { diarize?: boolean; speakerCount?: number; signal?: AbortSignal }
  ): Promise<{
    filename: string;
    transcription: string;
    model: string;
    format: string;
    diarized?: boolean;
    speakers?: string[];
    segments?: SpeakerSegment[];
  }> {
    const formData = new FormData();
    formData.append('file', file);
    if (options?.diarize) {
      formData.append('diarize', 'true');
      if (options.speakerCount && options.speakerCount >= 2) {
        formData.append('speaker_count', String(options.speakerCount));
      }
    }

    const res = await fetch(`${API_BASE_URL}/api/audio/transcribe`, {
      method: 'POST',
      headers: buildProviderHeaders(settings),
      body: formData,
      signal: options?.signal,
    });

    if (!res.ok) {
      throw new Error(await extractHttpError(res, `音频转写失败 (${res.status})`));
    }

    return res.json();
  },

  async *streamChat(
    payload: ChatStreamRequest,
    settings?: UserProviderSettings,
    signal?: AbortSignal
  ): AsyncGenerator<ChatStreamEvent, void, unknown> {
    const res = await fetch(`${API_BASE_URL}/api/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...buildProviderHeaders(settings),
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      throw new Error(await extractHttpError(res, `请求失败 (${res.status})`));
    }

    for await (const event of parseSseStream<ChatStreamEvent>(res)) {
      yield event;
    }
  },
};
