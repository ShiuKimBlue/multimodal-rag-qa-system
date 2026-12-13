import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { BookOpen, FileText, Image as ImageIcon, Layers, Mic } from 'lucide-react';
import { apiClient } from './api/client';
import { ChatInput } from './components/ChatInput';
import { HelpDialog } from './components/HelpDialog';
import { KnowledgeBaseDialog } from './components/KnowledgeBaseDialog';
import { MessageBubble } from './components/MessageBubble';
import { Navbar } from './components/Navbar';
import { OnboardingTour, TourStep } from './components/OnboardingTour';
import { ParticleBackground } from './components/ParticleBackground';
import { ReferenceDrawer } from './components/ReferenceDrawer';
import { SettingsDialog } from './components/SettingsDialog';
import { Sidebar } from './components/Sidebar';
import { ToastNotice } from './components/ToastNotice';
import { TopBar } from './components/TopBar';
import { Badge } from './components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './components/ui/dialog';
import { APP_META, DEFAULT_PROVIDER_SETTINGS, DEMO_KB_GROUPS } from './config/site';
import { MEETING_MINUTES_PROMPT } from './utils/audio';
import {
  AudioAttachment,
  ChatMessage,
  Conversation,
  HealthStatus,
  ImageAttachment,
  KnowledgeBaseInfo,
  PdfParserMode,
  ReferenceItem,
  ToastNoticeData,
  UserProviderSettings,
} from './types';

const STORAGE_KEYS = {
  conversations: 'mm_rag_conversations_v2',
  activeConvId: 'mm_rag_active_conv_v2',
  providerSettings: 'mm_rag_provider_settings_v2',
  onboardingDone: 'mm_rag_onboarding_done_v1',
} as const;

const ONBOARDING_STEPS: TourStep[] = [
  {
    id: 'status',
    target: 'status',
    title: '后端状态灯',
    description:
      '绿灯「演示在线」即可提问；若显示「唤醒中」请稍等数秒，离线时点此即可重连免费云端服务。',
    interactiveHint: '点一下状态灯，或轻触本卡片继续',
    allowCardClickAdvance: true,
    placement: 'bottom',
    padding: 6,
  },
  {
    id: 'kb-select',
    target: 'kb-select',
    title: '选择业务知识库',
    description:
      '点此切换预置演示库；右侧「文档管理」支持新建库并上传你的 PDF 持久化入库。',
    interactiveHint: '点下拉框挑选知识库，或轻触本卡片继续',
    allowCardClickAdvance: true,
    placement: 'bottom',
    padding: 5,
  },
  {
    id: 'model-pill',
    target: 'model-pill',
    title: '切换模型与 PDF 解析引擎',
    description:
      '左侧默认美团龙猫（LongCat-2.5）演示额度，可改模型或填自有 Key；右侧切换 PyMuPDF 秒读与 MinerU v4 OCR。',
    interactiveHint: '点此排按钮体验，或轻触本卡片继续',
    allowCardClickAdvance: true,
    placement: 'top',
    padding: 5,
  },
  {
    id: 'hero-logo',
    target: 'hero-logo',
    title: '点亮图标展开演示库',
    description: '点一下这颗中央图标，展开内置的多业务问答示例卡片。',
    interactiveHint: '点击上方发光图标继续',
    allowCardClickAdvance: false,
    placement: 'bottom',
    padding: 7,
  },
  {
    id: 'demo-card',
    target: 'demo-card',
    title: '一键发起溯源问答',
    description:
      '点击下方任意示例卡片即可自动检索知识库并附带 [1] 精确页码角标。',
    interactiveHint: '点击高亮卡片立即提问体验',
    allowCardClickAdvance: false,
    placement: 'auto',
    padding: 5,
  },
];

function normalizeBaseUrl(url?: string): string {
  return (url || '').trim().replace(/\/+$/, '');
}

function createEmptyConversation(
  kbId: string = APP_META.defaultKbId,
  defaults?: { llmModel: string; llmBaseUrl: string; pdfParserMode: PdfParserMode }
): Conversation {
  return {
    id: `conv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: '新对话',
    kbId,
    llmModel: defaults?.llmModel,
    llmBaseUrl: defaults?.llmBaseUrl,
    pdfParserMode: defaults?.pdfParserMode,
    messages: [],
    updatedAt: new Date().toISOString(),
  };
}

function loadSavedSettings(): UserProviderSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.providerSettings);
    if (!raw) return DEFAULT_PROVIDER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<UserProviderSettings>;
    const merged: UserProviderSettings = { ...DEFAULT_PROVIDER_SETTINGS, ...parsed };
    if (
      !merged.llmApiKey.trim() &&
      (merged.llmModel === 'deepseek-chat' ||
        merged.llmModel === 'deepseek-flash' ||
        normalizeBaseUrl(merged.llmBaseUrl) === 'https://api.deepseek.com/v1')
    ) {
      merged.llmBaseUrl = DEFAULT_PROVIDER_SETTINGS.llmBaseUrl;
      merged.llmModel = DEFAULT_PROVIDER_SETTINGS.llmModel;
    }
    if (
      !merged.embeddingApiKey &&
      merged.embeddingBaseUrl === 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    ) {
      merged.embeddingBaseUrl = DEFAULT_PROVIDER_SETTINGS.embeddingBaseUrl;
      merged.embeddingModel = DEFAULT_PROVIDER_SETTINGS.embeddingModel;
    }
    return merged;
  } catch {
    return DEFAULT_PROVIDER_SETTINGS;
  }
}

function loadSavedConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.conversations);
    if (!raw) return [createEmptyConversation()];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [createEmptyConversation()];
    }
    const sanitized: Conversation[] = parsed
      .filter(
        (conv): conv is Conversation =>
          Boolean(conv) &&
          typeof conv === 'object' &&
          typeof conv.id === 'string' &&
          conv.id.length > 0 &&
          Array.isArray(conv.messages)
      )
      .map((conv) => ({
        ...conv,
        title: typeof conv.title === 'string' && conv.title ? conv.title : '新对话',
        kbId: typeof conv.kbId === 'string' && conv.kbId ? conv.kbId : APP_META.defaultKbId,
        updatedAt: typeof conv.updatedAt === 'string' ? conv.updatedAt : new Date().toISOString(),
        messages: conv.messages
          .filter(
            (m): m is ChatMessage =>
              Boolean(m) &&
              typeof m === 'object' &&
              typeof m.id === 'string' &&
              (m.role === 'user' || m.role === 'assistant')
          )
          .map((m) =>
            m.isStreaming
              ? {
                  ...m,
                  isStreaming: false,
                  statusText: undefined,
                  content: m.content || '生成已中断。',
                }
              : {
                  ...m,
                  content: typeof m.content === 'string' ? m.content : '',
                }
          ),
      }));
    return sanitized.length > 0 ? sanitized : [createEmptyConversation()];
  } catch {
    return [createEmptyConversation()];
  }
}

export default function App() {
  const [providerSettings, setProviderSettings] = useState<UserProviderSettings>(loadSavedSettings);
  const [initialConvs] = useState<Conversation[]>(loadSavedConversations);
  const [conversations, setConversations] = useState<Conversation[]>(initialConvs);
  const [activeConvId, setActiveConvId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.activeConvId);
      return saved && initialConvs.some((c) => c.id === saved) ? saved : initialConvs[0].id;
    } catch {
      return initialConvs[0].id;
    }
  });

  const activeConversation =
    conversations.find((c) => c.id === activeConvId) || conversations[0];

  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBaseInfo[]>([
    {
      id: APP_META.defaultKbId,
      name: '电梯加装业务演示库',
      description: '预置政策、技术规范与客户方案',
      doc_count: 3,
      chunk_count: 24,
      is_demo: true,
    },
    {
      id: 'apparel_aigc_demo',
      name: '服装电商AIGC中台演示库',
      description: '服饰抖音爆文与违禁词、ComfyUI私有化算力成本、跨部门工作流PRD规范',
      doc_count: 3,
      chunk_count: 9,
      is_demo: true,
    },
  ]);
  const [selectedKbId, setSelectedKbId] = useState<string>(
    activeConversation?.kbId || APP_META.defaultKbId
  );

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState(false);

  const effectiveLlmModel = !providerSettings.llmApiKey.trim()
    ? health?.demo_default_model || providerSettings.llmModel
    : activeConversation?.llmModel &&
        normalizeBaseUrl(activeConversation.llmBaseUrl) === normalizeBaseUrl(providerSettings.llmBaseUrl)
      ? activeConversation.llmModel
      : providerSettings.llmModel;

  const effectivePdfParserMode: PdfParserMode =
    activeConversation?.pdfParserMode || providerSettings.pdfParserMode;

  const [inputValue, setInputValue] = useState('');
  const [streamingConvIds, setStreamingConvIds] = useState<string[]>([]);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState(false);
  const [audioDiarize, setAudioDiarize] = useState(false);
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);
  const [pendingAudios, setPendingAudios] = useState<AudioAttachment[]>([]);
  const [pdfProgress, setPdfProgress] = useState({
    active: false,
    filename: '',
    progress: 0,
    message: '',
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [demoExpanded, setDemoExpanded] = useState(false);
  const [kbDialogOpen, setKbDialogOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStepIndex, setTourStepIndex] = useState(0);
  const [kbDropdownOpen, setKbDropdownOpen] = useState(false);

  const [refDrawerOpen, setRefDrawerOpen] = useState(false);
  const [drawerRefs, setDrawerRefs] = useState<ReferenceItem[]>([]);
  const [selectedRef, setSelectedRef] = useState<ReferenceItem | undefined>();
  const [previewImage, setPreviewImage] = useState<{ dataUrl: string; name: string } | null>(null);
  const [toast, setToast] = useState<ToastNoticeData | null>(null);

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const chatAbortsRef = useRef<Map<string, AbortController>>(new Map());
  const audioAbortRef = useRef<AbortController | null>(null);
  const pdfAbortRef = useRef<AbortController | null>(null);
  const quotaWarnedRef = useRef(false);
  const compactStorageRef = useRef(false);
  const toastSeqRef = useRef(0);
  const conversationsRef = useRef<Conversation[]>(conversations);
  conversationsRef.current = conversations;
  const activeConvIdRef = useRef<string>(activeConvId);
  const tourAutoTriggeredRef = useRef(false);

  useEffect(() => {
    activeConvIdRef.current = activeConvId;
  }, [activeConvId]);

  useEffect(() => {
    const aborts = chatAbortsRef.current;
    return () => {
      aborts.forEach((ctrl) => ctrl.abort());
      aborts.clear();
      audioAbortRef.current?.abort();
      pdfAbortRef.current?.abort();
    };
  }, []);

  const notify = useCallback(
    (type: ToastNoticeData['type'], title: string, description?: string) => {
      setToast({ id: `${Date.now()}_${++toastSeqRef.current}`, type, title, description });
    },
    []
  );

  const handleCloseToast = useCallback(() => setToast(null), []);

  const handleCloseTour = useCallback(() => {
    tourAutoTriggeredRef.current = true;
    setTourOpen(false);
    try {
      localStorage.setItem(STORAGE_KEYS.onboardingDone, '1');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const hasAnyStreaming = conversations.some((conv) =>
      conv.messages.some((m) => m.isStreaming)
    );
    const buildCompact = () =>
      conversations.map((conv) => ({
        ...conv,
        messages: conv.messages.map((m) =>
          m.images && m.images.length > 0
            ? {
                ...m,
                images: undefined,
                strippedImageCount: (m.strippedImageCount || 0) + m.images.length,
              }
            : m
        ),
      }));

    if (hasAnyStreaming && compactStorageRef.current) {
      try {
        localStorage.setItem(STORAGE_KEYS.conversations, JSON.stringify(buildCompact()));
      } catch {
        // ignore
      }
    } else {
      try {
        localStorage.setItem(STORAGE_KEYS.conversations, JSON.stringify(conversations));
        compactStorageRef.current = false;
      } catch {
        compactStorageRef.current = true;
        // 若包含大量 Base64 原图超出浏览器约 5MB 配额，剥离历史图片 dataUrl 保住文本记录与会话切换
        try {
          localStorage.setItem(STORAGE_KEYS.conversations, JSON.stringify(buildCompact()));
          if (!quotaWarnedRef.current) {
            quotaWarnedRef.current = true;
            notify(
              'warning',
              '本地图片缓存空间已满',
              '已自动保留全部文字与音频转写记录，图片附件刷新后不再本地留存'
            );
          }
        } catch {
          // 极端受限或无痕环境静默忽略
        }
      }
    }

    try {
      localStorage.setItem(STORAGE_KEYS.activeConvId, activeConvId);
    } catch {
      // ignore
    }
  }, [conversations, activeConvId, notify]);

  const handleSaveSettings = (next: UserProviderSettings) => {
    setProviderSettings(next);
    setConversations((prev) =>
      prev.map((conv) =>
        conv.id === activeConvId
          ? {
              ...conv,
              llmModel: next.llmModel,
              llmBaseUrl: next.llmBaseUrl,
              pdfParserMode: next.pdfParserMode,
            }
          : conv
      )
    );
    try {
      localStorage.setItem(STORAGE_KEYS.providerSettings, JSON.stringify(next));
    } catch {
      // ignore
    }
    notify('success', '设置已保存', `当前对话模型: ${next.llmModel}`);
  };

  const handleChangePdfParserMode = (mode: PdfParserMode) => {
    const isTourModelStep =
      tourOpen && ONBOARDING_STEPS[tourStepIndex]?.id === 'model-pill';
    if (
      isTourModelStep &&
      mode === 'mineru' &&
      !providerSettings.mineruApiKey.trim() &&
      health &&
      !health.demo_mineru_configured
    ) {
      notify(
        'info',
        '演示环境默认使用 PyMuPDF',
        '如需启用 MinerU v4 云端 OCR，可在「设置」填入 MinerU API Key'
      );
      setTourStepIndex(3);
      return;
    }

    setConversations((prev) =>
      prev.map((conv) =>
        conv.id === activeConvId ? { ...conv, pdfParserMode: mode } : conv
      )
    );
    const nextSettings: UserProviderSettings = { ...providerSettings, pdfParserMode: mode };
    setProviderSettings(nextSettings);
    try {
      localStorage.setItem(STORAGE_KEYS.providerSettings, JSON.stringify(nextSettings));
    } catch {
      // ignore
    }
    if (isTourModelStep) {
      setTourStepIndex(3);
    }
  };

  const refreshKnowledgeBases = useCallback(async () => {
    try {
      const list = await apiClient.listKnowledgeBases();
      if (list.length > 0) {
        setKnowledgeBases(list);
        setSelectedKbId((prev) => (list.some((k) => k.id === prev) ? prev : list[0].id));
      }
    } catch {
      // 冷启动期间保持默认演示占位
    }
  }, []);

  const checkHealth = useCallback(
    async (signal?: AbortSignal) => {
      setHealthLoading(true);
      setHealthError(false);
      try {
        const res = await apiClient.health(signal);
        setHealth(res);
        setHealthError(false);
        await refreshKnowledgeBases();
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setHealthError(true);
        }
      } finally {
        setHealthLoading(false);
      }
    },
    [refreshKnowledgeBases]
  );

  useEffect(() => {
    const controller = new AbortController();
    void checkHealth(controller.signal);
    return () => controller.abort();
  }, [checkHealth]);

  const isActiveStreaming = streamingConvIds.includes(activeConversation.id);

  useEffect(() => {
    const el = scrollAreaRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeConversation?.messages, isActiveStreaming]);

  const updateConversationMessages = useCallback(
    (
      targetConvId: string,
      updater: (prev: ChatMessage[]) => ChatMessage[],
      opts?: { newTitle?: string; kbId?: string }
    ) => {
      setConversations((prev) =>
        prev.map((conv) => {
          if (conv.id !== targetConvId) return conv;
          const nextMsgs = updater(conv.messages);
          return {
            ...conv,
            title: opts?.newTitle ?? conv.title,
            kbId: opts?.kbId ?? conv.kbId,
            messages: nextMsgs,
            updatedAt: new Date().toISOString(),
          };
        })
      );
    },
    []
  );

  const handleUploadImage = (file: File) => {
    const isImageFile =
      file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(file.name);
    if (!isImageFile) {
      notify('warning', '不支持的文件类型', '请选择 PNG / JPG / WebP 等常见图片格式');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      notify('warning', '图片过大', '建议上传 8MB 以内的图片');
      return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = String(e.target?.result || '');
      if (!dataUrl.startsWith('data:image')) {
        notify('error', '图片解析失败', '无法读取所选图片，请更换图片后重试');
        return;
      }
      setPendingImages((prev) => [
        ...prev,
        { id: `${Date.now()}_${Math.random()}`, name: file.name, dataUrl },
      ]);
    };
    reader.onerror = () => {
      notify('error', '图片读取失败', '读取本地图片文件时出错，请重新选择');
    };
    reader.readAsDataURL(file);
  };

  const handleUploadAudio = async (file: File) => {
    if (file.size === 0) {
      notify('warning', '音频文件为空', '请选择有效的音频文件');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      notify('warning', '音频文件过大', '音频体积超过 25MB 限制，请裁短或压缩后重试');
      return;
    }
    audioAbortRef.current?.abort();
    const controller = new AbortController();
    audioAbortRef.current = controller;

    setIsTranscribingAudio(true);
    try {
      const res = await apiClient.transcribeAudio(file, providerSettings, {
        diarize: audioDiarize,
        signal: controller.signal,
      });
      setPendingAudios((prev) => [
        ...prev,
        {
          id: `${Date.now()}_${Math.random()}`,
          filename: res.filename,
          transcription: res.transcription,
          format: res.format,
          diarized: Boolean(res.diarized),
          speakers: res.speakers || [],
          segments: res.segments || [],
        },
      ]);
      if (res.diarized) {
        const spkCount = res.speakers?.length || 1;
        notify(
          'success',
          '说话人分离转写完成',
          `已识别 ${spkCount} 位说话人，可改名后提问或一键生成会议纪要`
        );
      } else {
        notify('success', 'Qwen3-ASR 转写完成', res.transcription.slice(0, 60));
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        notify('error', '语音转写失败', err instanceof Error ? err.message : undefined);
      }
    } finally {
      if (audioAbortRef.current === controller) {
        audioAbortRef.current = null;
        setIsTranscribingAudio(false);
      }
    }
  };

  const handleUpdatePendingAudio = (id: string, patch: Partial<AudioAttachment>) => {
    setPendingAudios((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const handleUploadPdfToKb = async (
    file: File,
    kbId: string = selectedKbId,
    parserMode: PdfParserMode = effectivePdfParserMode
  ) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      notify('warning', '仅支持 PDF 文档', '请选择扩展名为 .pdf 的文档上传入库');
      return;
    }
    if (file.size === 0) {
      notify('warning', 'PDF 文件为空', '请选择有效的 PDF 文档');
      return;
    }
    if (file.size > 30 * 1024 * 1024) {
      notify('warning', 'PDF 文件过大', 'PDF 体积超过 30MB 上限，请拆分或压缩后重试');
      return;
    }

    pdfAbortRef.current?.abort();
    const controller = new AbortController();
    pdfAbortRef.current = controller;

    setPdfProgress({
      active: true,
      filename: file.name,
      progress: 8,
      message: '准备上传 PDF...',
    });

    try {
      for await (const evt of apiClient.uploadPdfStream(
        file,
        kbId,
        parserMode,
        providerSettings,
        controller.signal
      )) {
        if (evt.type === 'progress') {
          setPdfProgress({
            active: true,
            filename: file.name,
            progress: evt.progress,
            message: evt.message,
          });
        } else if (evt.type === 'complete') {
          await refreshKnowledgeBases();
          notify(
            'success',
            'PDF 已解析入库',
            `${evt.document.filename}（${evt.document.page_count} 页，${evt.document.chunk_count} 个切片）`
          );
        } else if (evt.type === 'error') {
          throw new Error(evt.error);
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        notify('error', 'PDF 解析入库失败', err instanceof Error ? err.message : undefined);
      }
    } finally {
      if (pdfAbortRef.current === controller) {
        pdfAbortRef.current = null;
        setPdfProgress({ active: false, filename: '', progress: 0, message: '' });
      }
    }
  };

  const serializeHistory = (list: ChatMessage[]) => {
    const userMsgIndices: number[] = [];
    list.forEach((m, idx) => {
      if (m.role === 'user') userMsgIndices.push(idx);
    });
    // 与后端上下文策略一致，仅保留最近 2 条用户轮次的图片数据，避免多轮对话触发网关 413
    const keepImageIndices = new Set(userMsgIndices.slice(-2));
    return list.map((m, idx) => ({
      role: m.role,
      content: m.content,
      images: keepImageIndices.has(idx) ? m.images?.map((i) => i.dataUrl) : undefined,
      audio_transcriptions: m.audios?.map((a) => ({
        filename: a.filename,
        transcription: a.transcription,
      })),
    }));
  };

  const executeAssistantStream = async ({
    targetConvId,
    targetKbId,
    targetModel,
    targetSettings,
    assistantId,
    promptText,
    imagesSnapshot,
    audiosSnapshot,
    historySnapshot,
    restoreOnEmptyError = false,
  }: {
    targetConvId: string;
    targetKbId: string;
    targetModel: string;
    targetSettings: UserProviderSettings;
    assistantId: string;
    promptText: string;
    imagesSnapshot: ImageAttachment[];
    audiosSnapshot: AudioAttachment[];
    historySnapshot: ReturnType<typeof serializeHistory>;
    restoreOnEmptyError?: boolean;
  }) => {
    const controller = new AbortController();
    chatAbortsRef.current.set(targetConvId, controller);

    let accumulated = '';
    let streamCompleted = false;

    try {
      for await (const evt of apiClient.streamChat(
        {
          message: promptText,
          images: imagesSnapshot.map((i) => i.dataUrl),
          audio_transcriptions: audiosSnapshot.map((a) => ({
            filename: a.filename,
            transcription: a.transcription,
          })),
          history: historySnapshot,
          kb_id: targetKbId,
          model: targetSettings.llmApiKey.trim() ? targetModel : '',
          thread_id: targetConvId,
          top_k: 5,
        },
        targetSettings,
        controller.signal
      )) {
        if (evt.type === 'status') {
          updateConversationMessages(targetConvId, (prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, statusText: evt.message } : m))
          );
        } else if (evt.type === 'retrieval_done') {
          updateConversationMessages(targetConvId, (prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, retrievedCount: evt.retrieved_count } : m
            )
          );
        } else if (evt.type === 'content_delta') {
          accumulated += evt.content;
          updateConversationMessages(targetConvId, (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: accumulated, statusText: undefined }
                : m
            )
          );
        } else if (evt.type === 'message_complete') {
          streamCompleted = true;
          updateConversationMessages(targetConvId, (prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: evt.full_content || accumulated,
                    references: evt.references || [],
                    retrievedCount: evt.retrieved_count ?? m.retrievedCount,
                    isStreaming: false,
                    statusText: undefined,
                  }
                : m
            )
          );
        } else if (evt.type === 'error') {
          throw new Error(evt.error);
        }
      }

      if (!streamCompleted && !controller.signal.aborted) {
        throw new Error('响应流提前中断，未能接收完整回复，请重试。');
      }
    } catch (err) {
      const isAbort = (err as Error).name === 'AbortError' || controller.signal.aborted;
      if (isAbort) {
        updateConversationMessages(targetConvId, (prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: accumulated || '已手动停止生成。',
                  isStreaming: false,
                  statusText: undefined,
                }
              : m
          )
        );
      } else {
        const msg = err instanceof Error ? err.message : '未知错误';
        if (restoreOnEmptyError && !accumulated && activeConvIdRef.current === targetConvId) {
          if (imagesSnapshot.length > 0) {
            setPendingImages((prev) => [
              ...imagesSnapshot.filter((s) => !prev.some((p) => p.id === s.id)),
              ...prev,
            ]);
          }
          if (audiosSnapshot.length > 0) {
            setPendingAudios((prev) => [
              ...audiosSnapshot.filter((s) => !prev.some((p) => p.id === s.id)),
              ...prev,
            ]);
          }
        }
        updateConversationMessages(targetConvId, (prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content: accumulated
                    ? `${accumulated}\n\n> ⚠️ ${msg}`
                    : `请求未能完成：${msg}`,
                  isStreaming: false,
                  statusText: undefined,
                }
              : m
          )
        );
        notify('error', '问答请求失败', msg);
      }
    } finally {
      chatAbortsRef.current.delete(targetConvId);
      setStreamingConvIds((prev) => prev.filter((id) => id !== targetConvId));
      updateConversationMessages(targetConvId, (prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, isStreaming: false } : m))
      );
    }
  };

  const sendMessage = async (overrideText?: string, overrideKbId?: string) => {
    if (tourOpen) {
      handleCloseTour();
    }
    const text = (overrideText ?? inputValue).trim();
    const targetConvId = activeConversation.id;
    if (
      (!text && pendingImages.length === 0 && pendingAudios.length === 0) ||
      streamingConvIds.includes(targetConvId) ||
      chatAbortsRef.current.has(targetConvId)
    ) {
      return;
    }

    const targetKbId = overrideKbId || selectedKbId;
    if (overrideKbId && overrideKbId !== selectedKbId) {
      setSelectedKbId(overrideKbId);
    }
    const targetModel = effectiveLlmModel;
    const targetSettings: UserProviderSettings = { ...providerSettings, llmModel: targetModel };

    const imagesSnapshot = [...pendingImages];
    const audiosSnapshot = [...pendingAudios];
    const historySnapshot = serializeHistory(activeConversation.messages);

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
      images: imagesSnapshot.length > 0 ? imagesSnapshot : undefined,
      audios: audiosSnapshot.length > 0 ? audiosSnapshot : undefined,
      timestamp: new Date().toISOString(),
    };

    const assistantId = `a_${Date.now() + 1}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      isStreaming: true,
      statusText: '正在检索知识库并组织回答...',
    };

    const nextTitle =
      activeConversation.messages.length === 0
        ? (text || imagesSnapshot[0]?.name || audiosSnapshot[0]?.filename || '新对话').slice(0, 24)
        : undefined;

    if (!overrideText) setInputValue('');
    setPendingImages([]);
    setPendingAudios([]);
    setStreamingConvIds((prev) => (prev.includes(targetConvId) ? prev : [...prev, targetConvId]));

    updateConversationMessages(targetConvId, (prev) => [...prev, userMsg, assistantPlaceholder], {
      newTitle: nextTitle,
      kbId: targetKbId,
    });

    await executeAssistantStream({
      targetConvId,
      targetKbId,
      targetModel,
      targetSettings,
      assistantId,
      promptText: text,
      imagesSnapshot,
      audiosSnapshot,
      historySnapshot,
      restoreOnEmptyError: true,
    });
  };

  const handleRetryMessage = async (assistantMsgId: string) => {
    const targetConv = activeConversation;
    const targetConvId = targetConv.id;
    if (
      streamingConvIds.includes(targetConvId) ||
      chatAbortsRef.current.has(targetConvId)
    ) {
      return;
    }

    const assistantIdx = targetConv.messages.findIndex((m) => m.id === assistantMsgId);
    if (assistantIdx <= 0) return;
    const userMsg = targetConv.messages[assistantIdx - 1];
    if (!userMsg || userMsg.role !== 'user') return;

    const imagesSnapshot = userMsg.images ? [...userMsg.images] : [];
    const audiosSnapshot = userMsg.audios ? [...userMsg.audios] : [];
    const hadStrippedImages =
      imagesSnapshot.length === 0 && (userMsg.strippedImageCount || 0) > 0;
    if (hadStrippedImages && !userMsg.content.trim() && audiosSnapshot.length === 0) {
      notify('warning', '原图未持久化保存', '刷新前的图片附件未写入本地缓存，请重新上传图片后再提问');
      return;
    }
    if (hadStrippedImages) {
      notify('info', '原图未持久化', '历史图片附件未本地保留，本次将基于原文字/音频内容重新回答');
    }

    const targetKbId = selectedKbId;
    const targetModel = effectiveLlmModel;
    const targetSettings: UserProviderSettings = { ...providerSettings, llmModel: targetModel };
    const historySnapshot = serializeHistory(targetConv.messages.slice(0, assistantIdx - 1));

    setStreamingConvIds((prev) => (prev.includes(targetConvId) ? prev : [...prev, targetConvId]));
    updateConversationMessages(
      targetConvId,
      (prev) =>
        prev.slice(0, assistantIdx + 1).map((m, idx) =>
          idx === assistantIdx
            ? {
                ...m,
                content: '',
                references: undefined,
                retrievedCount: undefined,
                timestamp: new Date().toISOString(),
                isStreaming: true,
                statusText: '正在重新检索知识库并组织回答...',
              }
            : m
        ),
      { kbId: targetKbId }
    );

    await executeAssistantStream({
      targetConvId,
      targetKbId,
      targetModel,
      targetSettings,
      assistantId: assistantMsgId,
      promptText: userMsg.content,
      imagesSnapshot,
      audiosSnapshot,
      historySnapshot,
      restoreOnEmptyError: false,
    });
  };

  const handleStop = () => {
    chatAbortsRef.current.get(activeConvId)?.abort();
  };

  const handleNewConversation = () => {
    const created = createEmptyConversation(selectedKbId, {
      llmModel: effectiveLlmModel,
      llmBaseUrl: providerSettings.llmBaseUrl,
      pdfParserMode: effectivePdfParserMode,
    });
    setConversations((prev) => [created, ...prev]);
    setActiveConvId(created.id);
  };

  const handleSelectConversation = (id: string) => {
    const target = conversations.find((c) => c.id === id);
    if (!target) return;
    setActiveConvId(id);
    if (target.kbId) setSelectedKbId(target.kbId);
  };

  const handleDeleteConversation = (id: string) => {
    chatAbortsRef.current.get(id)?.abort();
    chatAbortsRef.current.delete(id);
    setStreamingConvIds((prev) => prev.filter((sid) => sid !== id));

    const remaining = conversationsRef.current.filter((c) => c.id !== id);
    const fresh =
      remaining.length === 0
        ? createEmptyConversation(selectedKbId, {
            llmModel: effectiveLlmModel,
            llmBaseUrl: providerSettings.llmBaseUrl,
            pdfParserMode: effectivePdfParserMode,
          })
        : null;
    const nextList = fresh ? [fresh] : remaining;
    conversationsRef.current = nextList;

    // 使用函数式 updater 保留后台流并发对其他对话写入的消息更新，同时将导航状态切换放在 updater 外执行
    setConversations((prev) => {
      const filtered = prev.filter((c) => c.id !== id);
      return filtered.length > 0 ? filtered : [fresh!];
    });

    if (fresh) {
      activeConvIdRef.current = fresh.id;
      setActiveConvId(fresh.id);
    } else if (id === activeConvIdRef.current) {
      const nextActive = remaining[0];
      activeConvIdRef.current = nextActive.id;
      setActiveConvId(nextActive.id);
      if (nextActive.kbId) {
        setSelectedKbId(nextActive.kbId);
      }
    }
  };

  const handleReferenceClick = (refs: ReferenceItem[], clicked: ReferenceItem) => {
    setDrawerRefs(refs);
    setSelectedRef(clicked);
    setRefDrawerOpen(true);
  };

  useEffect(() => {
    if (tourAutoTriggeredRef.current) return;
    try {
      if (localStorage.getItem(STORAGE_KEYS.onboardingDone) === '1') {
        tourAutoTriggeredRef.current = true;
        return;
      }
    } catch {
      // 忽略无痕或存储受限环境
    }
    if ((activeConversation?.messages.length || 0) > 0) return;

    const timer = window.setTimeout(() => {
      tourAutoTriggeredRef.current = true;
      setTourStepIndex(0);
      setTourOpen(true);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [activeConversation?.messages.length]);

  const handleTourStepChange = useCallback((nextIndex: number) => {
    const bounded = Math.max(0, Math.min(nextIndex, ONBOARDING_STEPS.length - 1));
    if (ONBOARDING_STEPS[bounded]?.id === 'demo-card') {
      setDemoExpanded(true);
    }
    setTourStepIndex(bounded);
  }, []);

  const handleKbDropdownOpenChange = useCallback(
    (open: boolean) => {
      setKbDropdownOpen(open);
      if (!open && tourOpen && ONBOARDING_STEPS[tourStepIndex]?.id === 'kb-select') {
        setTourStepIndex(2);
      }
    },
    [tourOpen, tourStepIndex]
  );

  const handleSettingsOpenChange = useCallback(
    (open: boolean) => {
      setSettingsOpen(open);
      if (!open && tourOpen && ONBOARDING_STEPS[tourStepIndex]?.id === 'model-pill') {
        setTourStepIndex(3);
      }
    },
    [tourOpen, tourStepIndex]
  );

  const handleReplayTour = useCallback(() => {
    tourAutoTriggeredRef.current = true;
    if ((activeConversation?.messages.length || 0) > 0) {
      const existingEmpty = conversations.find((c) => c.messages.length === 0);
      if (existingEmpty) {
        setActiveConvId(existingEmpty.id);
        if (existingEmpty.kbId) setSelectedKbId(existingEmpty.kbId);
      } else {
        const created = createEmptyConversation(selectedKbId, {
          llmModel: effectiveLlmModel,
          llmBaseUrl: providerSettings.llmBaseUrl,
          pdfParserMode: effectivePdfParserMode,
        });
        setConversations((prev) => [created, ...prev]);
        setActiveConvId(created.id);
      }
    }
    setDemoExpanded(false);
    window.setTimeout(() => {
      setTourStepIndex(0);
      setTourOpen(true);
    }, 120);
  }, [
    activeConversation?.messages.length,
    conversations,
    selectedKbId,
    effectiveLlmModel,
    providerSettings.llmBaseUrl,
    effectivePdfParserMode,
  ]);

  const settingsDialogValue = useMemo(
    () => ({
      ...providerSettings,
      llmModel: effectiveLlmModel,
      pdfParserMode: effectivePdfParserMode,
    }),
    [providerSettings, effectiveLlmModel, effectivePdfParserMode]
  );

  const messages = activeConversation?.messages || [];

  return (
    <MotionConfig reducedMotion="user">
      <div className="h-[100dvh] bg-background text-foreground flex flex-col relative overflow-hidden">
      <ParticleBackground />

      <Navbar
        health={health}
        healthLoading={healthLoading}
        healthError={healthError}
        onRetryHealth={() => void checkHealth()}
        onOpenMobileMenu={() => setMobileMenuOpen(true)}
        tourStatusStepActive={tourOpen && ONBOARDING_STEPS[tourStepIndex]?.id === 'status'}
        onTourStatusAdvance={() => setTourStepIndex(1)}
      />

      <div className="flex-1 flex min-h-0 relative z-10">
        <Sidebar
          isCollapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          mobileOpen={mobileMenuOpen}
          onMobileOpenChange={setMobileMenuOpen}
          conversations={conversations}
          activeConversationId={activeConvId}
          streamingConvIds={streamingConvIds}
          onSelectConversation={handleSelectConversation}
          onNewConversation={handleNewConversation}
          onDeleteConversation={handleDeleteConversation}
          onOpenKnowledgeManager={() => setKbDialogOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          knowledgeBaseCount={knowledgeBases.length}
        />

        <main className="flex-1 flex flex-col min-w-0 min-h-0 relative">
          <TopBar
            knowledgeBases={knowledgeBases}
            selectedKbId={selectedKbId}
            onSelectKb={(id) => setSelectedKbId(id)}
            onOpenKnowledgeManager={() => setKbDialogOpen(true)}
            onOpenHelp={() => setHelpOpen(true)}
            onKbDropdownOpenChange={handleKbDropdownOpenChange}
          />

          <div ref={scrollAreaRef} className="flex-1 overflow-y-auto chat-scroll">
            <div className="max-w-4xl mx-auto px-3 sm:px-6 py-4 sm:py-8">
              {messages.length === 0 ? (
                <div className="py-3 sm:py-6 space-y-6">
                  {/* 紧凑视觉焦点 Hero，保证手机首屏即可看见一键演示 */}
                  <div className="text-center space-y-2.5">
                    <button
                      type="button"
                      data-tour="hero-logo"
                      onClick={() => {
                        if (tourOpen && ONBOARDING_STEPS[tourStepIndex]?.id === 'hero-logo') {
                          setDemoExpanded(true);
                          setTourStepIndex(4);
                          return;
                        }
                        setDemoExpanded((prev) => !prev);
                      }}
                      aria-expanded={demoExpanded}
                      aria-label="演示体验：展开或收起预置业务演示库"
                      title="演示体验 · 点击问题立即触发 RAG 检索与溯源"
                      className={`w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white mx-auto flex items-center justify-center shadow-lg cursor-pointer transition-all hover:scale-105 hover:shadow-xl active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
                        demoExpanded
                          ? 'ring-2 ring-blue-500/45 ring-offset-2 ring-offset-background'
                          : ''
                      }`}
                    >
                      <Layers className="w-6 h-6 sm:w-7 sm:h-7" />
                    </button>
                    <h2 className="text-xl sm:text-3xl font-semibold tracking-tight">
                      {APP_META.title}
                    </h2>
                    <p className="text-xs sm:text-sm text-muted-foreground max-w-xl mx-auto leading-relaxed">
                      可溯源的多模态RAG系统，支持文档、图像、语音联合检索。
                    </p>
                  </div>

                  {/* 四大能力紧凑胶囊条 */}
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
                    {[
                      {
                        icon: BookOpen,
                        color: 'text-blue-500 bg-blue-500/10',
                        title: '持久化混合 RAG',
                        desc: 'BM25 + 向量召回，[n] 页码直达',
                      },
                      {
                        icon: FileText,
                        color: 'text-orange-500 bg-orange-500/10',
                        title: '双模 PDF 解析',
                        desc: 'PyMuPDF 秒读 + MinerU v4 OCR',
                      },
                      {
                        icon: ImageIcon,
                        color: 'text-emerald-500 bg-emerald-500/10',
                        title: '图像视觉问答',
                        desc: '桌面传图 & 手机拍照分析',
                      },
                      {
                        icon: Mic,
                        color: 'text-purple-500 bg-purple-500/10',
                        title: '智能语音与会议纪要',
                        desc: 'Qwen3-ASR 普粤 + 说话人分离',
                      },
                    ].map((card) => (
                      <div
                        key={card.title}
                        className="p-2.5 sm:p-3.5 rounded-2xl border border-border bg-card/75 backdrop-blur-md flex items-start gap-2.5"
                      >
                        <div
                          className={`w-8 h-8 rounded-xl ${card.color} flex items-center justify-center flex-shrink-0`}
                        >
                          <card.icon className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs sm:text-sm font-medium truncate">{card.title}</div>
                          <div className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                            {card.desc}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* 点击 Hero 中央图标后平滑展开预设业务演示库（默认收起保持整洁） */}
                  <AnimatePresence initial={false}>
                    {demoExpanded && (
                      <motion.div
                        key="demo-kb-groups"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
                        className="overflow-hidden !mt-0"
                      >
                        <div className="pt-6 space-y-5">
                          {DEMO_KB_GROUPS.map((group, groupIdx) => {
                            const liveKb = knowledgeBases.find((k) => k.id === group.kbId);
                            return (
                              <div key={group.kbId} className="space-y-2.5">
                                <div className="flex items-center justify-between gap-2 px-0.5">
                                  <span className="text-xs font-medium text-muted-foreground">
                                    {liveKb?.name || group.kbName}
                                  </span>
                                  <Badge variant="outline" className="text-[11px] flex-shrink-0">
                                    {group.badgeLabel}
                                    {liveKb ? ` · ${liveKb.doc_count}文档` : ''}
                                  </Badge>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                  {group.prompts.map((item, itemIdx) => (
                                    <button
                                      key={`${group.kbId}_${item.title}`}
                                      type="button"
                                      data-tour={
                                        groupIdx === 0 && itemIdx === 0 ? 'demo-card' : undefined
                                      }
                                      onClick={() => void sendMessage(item.question, group.kbId)}
                                      className="p-3.5 rounded-2xl border border-border bg-card/85 hover:bg-accent/70 hover:border-blue-500/40 text-left transition-all active:scale-[0.98] shadow-sm"
                                    >
                                      <div className="flex items-center justify-between gap-2 mb-1.5">
                                        <span className="text-xs font-semibold text-foreground">
                                          {item.title}
                                        </span>
                                        <Badge variant="secondary" className="text-[10px]">
                                          {item.tag}
                                        </Badge>
                                      </div>
                                      <p className="text-xs text-muted-foreground line-clamp-3 leading-relaxed">
                                        {item.question}
                                      </p>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              ) : (
                messages.map((msg, idx) => {
                  const prevMsg = idx > 0 ? messages[idx - 1] : undefined;
                  const missingOnlyStrippedImages =
                    prevMsg?.role === 'user' &&
                    !prevMsg.content.trim() &&
                    !(prevMsg.images && prevMsg.images.length > 0) &&
                    !(prevMsg.audios && prevMsg.audios.length > 0) &&
                    (prevMsg.strippedImageCount || 0) > 0;
                  const canRetry =
                    msg.role === 'assistant' &&
                    idx === messages.length - 1 &&
                    idx > 0 &&
                    prevMsg?.role === 'user' &&
                    !missingOnlyStrippedImages &&
                    !msg.isStreaming &&
                    !isActiveStreaming;
                  return (
                    <MessageBubble
                      key={msg.id}
                      message={msg}
                      canRetry={canRetry}
                      onRetry={() => void handleRetryMessage(msg.id)}
                      onReferenceClick={handleReferenceClick}
                      onPreviewImage={(dataUrl, name) => setPreviewImage({ dataUrl, name })}
                    />
                  );
                })
              )}
            </div>
          </div>

          <ChatInput
            value={inputValue}
            onChange={setInputValue}
            onSend={() => void sendMessage()}
            onStop={handleStop}
            onUploadPdf={(f) => void handleUploadPdfToKb(f)}
            onUploadImage={handleUploadImage}
            onUploadAudio={(f) => void handleUploadAudio(f)}
            onOpenSettings={() => setSettingsOpen(true)}
            onNotify={notify}
            activeModel={effectiveLlmModel}
            isCustomKey={Boolean(providerSettings.llmApiKey.trim())}
            pdfParserMode={effectivePdfParserMode}
            onChangePdfParserMode={handleChangePdfParserMode}
            isStreaming={isActiveStreaming}
            isTranscribingAudio={isTranscribingAudio}
            pdfProgress={pdfProgress}
            pendingImages={pendingImages}
            onRemoveImage={(id) =>
              setPendingImages((prev) => prev.filter((img) => img.id !== id))
            }
            pendingAudios={pendingAudios}
            onRemoveAudio={(id) =>
              setPendingAudios((prev) => prev.filter((a) => a.id !== id))
            }
            audioDiarize={audioDiarize}
            onToggleAudioDiarize={() => setAudioDiarize((v) => !v)}
            onUpdateAudio={handleUpdatePendingAudio}
            onGenerateMeetingMinutes={() => void sendMessage(MEETING_MINUTES_PROMPT)}
          />
        </main>
      </div>

      <ReferenceDrawer
        isOpen={refDrawerOpen}
        onClose={() => setRefDrawerOpen(false)}
        references={drawerRefs}
        selectedReference={selectedRef}
        onSelectReference={setSelectedRef}
      />

      <KnowledgeBaseDialog
        open={kbDialogOpen}
        onOpenChange={setKbDialogOpen}
        knowledgeBases={knowledgeBases}
        selectedKbId={selectedKbId}
        onSelectKb={setSelectedKbId}
        onRefreshKbs={refreshKnowledgeBases}
        onUploadPdfToKb={handleUploadPdfToKb}
        defaultParserMode={effectivePdfParserMode}
        onNotify={notify}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={handleSettingsOpenChange}
        settings={settingsDialogValue}
        onSave={handleSaveSettings}
      />

      <HelpDialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        langchainVersion={health?.langchain_version}
        onReplayTour={handleReplayTour}
      />

      <Dialog open={Boolean(previewImage)} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent className="w-[95vw] max-w-3xl p-3 sm:p-5">
          <DialogHeader>
            <DialogTitle className="text-sm truncate">{previewImage?.name || '图片预览'}</DialogTitle>
          </DialogHeader>
          {previewImage && (
            <div className="max-h-[75vh] overflow-auto flex items-center justify-center rounded-xl bg-muted/40 p-2">
              <img
                src={previewImage.dataUrl}
                alt={previewImage.name}
                className="max-w-full max-h-[70vh] object-contain rounded-lg"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      <OnboardingTour
        open={
          tourOpen &&
          messages.length === 0 &&
          !settingsOpen &&
          !kbDialogOpen &&
          !helpOpen &&
          !mobileMenuOpen &&
          !kbDropdownOpen &&
          !refDrawerOpen &&
          !previewImage
        }
        stepIndex={tourStepIndex}
        steps={ONBOARDING_STEPS}
        onStepChange={handleTourStepChange}
        onClose={() => handleCloseTour()}
      />

      <ToastNotice toast={toast} onClose={handleCloseToast} />
      </div>
    </MotionConfig>
  );
}
