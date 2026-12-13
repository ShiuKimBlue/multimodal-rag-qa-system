export type ThemeMode = 'light' | 'dark' | 'system';

export type PdfParserMode = 'pymupdf' | 'mineru';

export interface ProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
  description: string;
}

export interface UserProviderSettings {
  llmApiKey: string;
  llmBaseUrl: string;
  llmModel: string;
  embeddingApiKey: string;
  embeddingBaseUrl: string;
  embeddingModel: string;
  asrApiKey: string;
  asrBaseUrl: string;
  asrModel: string;
  mineruApiKey: string;
  mineruBaseUrl: string;
  pdfParserMode: PdfParserMode;
}

export interface ReferenceItem {
  id: number;
  text: string;
  source: string;
  page: number;
  chunk_id: number;
  source_info: string;
  score?: number;
  parser?: string;
}

export interface ImageAttachment {
  id: string;
  name: string;
  dataUrl: string;
}

export interface SpeakerSegment {
  speaker_id: number;
  speaker_label: string;
  begin_ms: number;
  end_ms: number;
  text: string;
}

export interface AudioAttachment {
  id: string;
  filename: string;
  transcription: string;
  format: string;
  diarized?: boolean;
  speakers?: string[];
  speakerNameMap?: Record<string, string>;
  segments?: SpeakerSegment[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  images?: ImageAttachment[];
  strippedImageCount?: number;
  audios?: AudioAttachment[];
  references?: ReferenceItem[];
  retrievedCount?: number;
  timestamp: string;
  isStreaming?: boolean;
  statusText?: string;
}

export interface Conversation {
  id: string;
  title: string;
  kbId: string;
  llmModel?: string;
  llmBaseUrl?: string;
  pdfParserMode?: PdfParserMode;
  messages: ChatMessage[];
  updatedAt: string;
}

export interface KnowledgeBaseInfo {
  id: string;
  name: string;
  description: string;
  doc_count: number;
  chunk_count: number;
  is_demo: boolean;
  updated_at?: string;
}

export interface DocumentInfo {
  doc_id: string;
  kb_id: string;
  filename: string;
  parser_mode: string;
  page_count: number;
  chunk_count: number;
  created_at: string;
}

export interface HealthStatus {
  status: string;
  service: string;
  langchain_version: string;
  demo_ready: boolean;
  demo_llm_configured: boolean;
  demo_default_model?: string;
  demo_embedding_configured: boolean;
  demo_asr_configured: boolean;
  demo_mineru_configured: boolean;
  vector_backend: string;
  knowledge_bases_count: number;
}

export interface ToastNoticeData {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info';
  title: string;
  description?: string;
  duration?: number;
}
