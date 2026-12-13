import { ClipboardEvent, DragEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Cpu,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Radio,
  Send,
  Sparkles,
  Square,
  Users,
  X,
} from 'lucide-react';
import { AudioAttachment, ImageAttachment, PdfParserMode } from '../types';
import {
  formatDiarizedTranscript,
  formatMsTimestamp,
  getSpeakerBadgeStyle,
  resolveSpeakerName,
} from '../utils/audio';
import { Button } from './ui/button';
import { Progress } from './ui/progress';
import { Textarea } from './ui/textarea';
import { cn } from './ui/utils';

interface PdfUploadProgress {
  active: boolean;
  filename: string;
  progress: number;
  message: string;
}

interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onUploadPdf: (file: File) => void;
  onUploadImage: (file: File) => void;
  onUploadAudio: (file: File) => void;
  onOpenSettings: () => void;
  onNotify: (type: 'error' | 'warning' | 'info' | 'success', title: string, description?: string) => void;
  activeModel: string;
  isCustomKey: boolean;
  pdfParserMode: PdfParserMode;
  onChangePdfParserMode: (mode: PdfParserMode) => void;
  isStreaming: boolean;
  isTranscribingAudio: boolean;
  pdfProgress: PdfUploadProgress;
  pendingImages: ImageAttachment[];
  onRemoveImage: (id: string) => void;
  pendingAudios: AudioAttachment[];
  onRemoveAudio: (id: string) => void;
  audioDiarize: boolean;
  onToggleAudioDiarize: () => void;
  onUpdateAudio: (id: string, patch: Partial<AudioAttachment>) => void;
  onGenerateMeetingMinutes: () => void;
}

function isLikelyTextOnlyModel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (lower.includes('flash') || lower.includes('vl') || lower.includes('vision')) {
    return false;
  }
  return (
    lower === 'deepseek-chat' ||
    lower === 'deepseek-coder' ||
    lower === 'deepseek-reasoner' ||
    lower.startsWith('qwen-plus') ||
    lower.startsWith('qwen-max') ||
    lower.startsWith('qwen-turbo') ||
    lower.startsWith('qwen-long') ||
    lower.startsWith('gpt-3.5') ||
    lower === 'o1-mini' ||
    lower === 'o1-preview' ||
    lower === 'o3-mini'
  );
}

export function ChatInput({
  value,
  onChange,
  onSend,
  onStop,
  onUploadPdf,
  onUploadImage,
  onUploadAudio,
  onOpenSettings,
  onNotify,
  activeModel,
  isCustomKey,
  pdfParserMode,
  onChangePdfParserMode,
  isStreaming,
  isTranscribingAudio,
  pdfProgress,
  pendingImages,
  onRemoveImage,
  pendingAudios,
  onRemoveAudio,
  audioDiarize,
  onToggleAudioDiarize,
  onUpdateAudio,
  onGenerateMeetingMinutes,
}: ChatInputProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
    el.style.overflowY = el.scrollHeight > 144 ? 'auto' : 'hidden';
  }, [value]);

  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  const canRecord =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  useEffect(() => {
    if (!isRecording) {
      setRecordSeconds(0);
      return;
    }
    const timer = setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const canSend =
    !isStreaming &&
    !isTranscribingAudio &&
    !isRecording &&
    (Boolean(value.trim()) || pendingImages.length > 0 || pendingAudios.length > 0);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (canSend) {
        onSend();
      } else if (
        isStreaming &&
        (value.trim() || pendingImages.length > 0 || pendingAudios.length > 0)
      ) {
        onNotify('info', '当前回复生成中', '生成完成或点击右下角停止后即可发送');
      }
    }
  };

  const toggleRecording = async () => {
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const finalType = recorder.mimeType || 'audio/webm';
        const ext = finalType.includes('mp4') ? 'm4a' : 'webm';
        const blob = new Blob(chunksRef.current, { type: finalType });
        if (blob.size > 512) {
          const file = new File([blob], `voice_${Date.now()}.${ext}`, { type: finalType });
          onUploadAudio(file);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      onNotify(
        'warning',
        '无法启动麦克风录音',
        '请检查浏览器麦克风权限，或改用右侧按钮直接上传 MP3/M4A/WAV 音频文件。'
      );
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    let handledImage = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          onUploadImage(file);
          handledImage = true;
        }
      }
    }
    if (handledImage) {
      e.preventDefault();
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!isDraggingFile) setIsDraggingFile(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDraggingFile(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;

    let pdfTaken = pdfProgress.active;
    let audioTaken = isTranscribingAudio || isRecording;
    const skippedReasons: string[] = [];

    for (const file of files) {
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.pdf') || file.type === 'application/pdf') {
        if (pdfTaken) {
          skippedReasons.push(`已跳过 ${file.name}（同时仅解析 1 个 PDF）`);
        } else {
          pdfTaken = true;
          onUploadPdf(file);
        }
      } else if (
        file.type.startsWith('image/') ||
        /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(lowerName)
      ) {
        onUploadImage(file);
      } else if (
        file.type.startsWith('audio/') ||
        /\.(mp3|wav|m4a|aac|ogg|flac|webm)$/i.test(lowerName)
      ) {
        if (audioTaken) {
          skippedReasons.push(`已跳过 ${file.name}（同时仅转写 1 段音频）`);
        } else {
          audioTaken = true;
          onUploadAudio(file);
        }
      } else {
        skippedReasons.push(`不支持格式: ${file.name}`);
      }
    }

    if (skippedReasons.length > 0) {
      onNotify('warning', '部分拖入文件未处理', skippedReasons.join('；'));
    }
  };

  const showVisionHint = pendingImages.length > 0 && isLikelyTextOnlyModel(activeModel);

  return (
    <div className="bg-background/85 backdrop-blur-xl border-t border-border px-3 sm:px-5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex-shrink-0">
      <div className="max-w-4xl mx-auto space-y-2">
        <AnimatePresence initial={false}>
          {pdfProgress.active && (
            <motion.div
              key="pdf-progress"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/25">
                <div className="flex items-center justify-between gap-2 mb-1 text-xs">
                  <div className="flex items-center gap-2 font-medium text-blue-700 dark:text-blue-300 truncate">
                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                    <span className="truncate">正在入库: {pdfProgress.filename}</span>
                  </div>
                  <span className="font-mono text-muted-foreground">{pdfProgress.progress}%</span>
                </div>
                <Progress value={pdfProgress.progress} className="h-1.5 mb-1" />
                <p className="text-[11px] text-muted-foreground truncate">{pdfProgress.message}</p>
              </div>
            </motion.div>
          )}

          {isRecording && (
            <motion.div
              key="recording-bar"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300">
                <div className="flex items-center gap-2">
                  <Radio className="w-4 h-4 animate-pulse text-red-500" />
                  <span>
                    正在录音（{recordSeconds}s）· 说完点击右侧停止即可送入
                    {audioDiarize ? ' Fun-ASR 说话人分离' : ' Qwen3-ASR 识别'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void toggleRecording()}
                  className="px-2.5 py-1 rounded-md bg-red-600 text-white font-medium hover:bg-red-700 active:scale-95 transition-transform"
                >
                  完成录音
                </button>
              </div>
            </motion.div>
          )}

          {isTranscribingAudio && (
            <motion.div
              key="transcribing-bar"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-purple-500/10 border border-purple-500/25 text-xs text-purple-700 dark:text-purple-300">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>
                  {audioDiarize
                    ? '正在通过 Fun-ASR 进行说话人分离转写（多人对话约需数秒）...'
                    : '正在通过 Qwen3-ASR 识别普通话 / 粤语语音...'}
                </span>
              </div>
            </motion.div>
          )}

          {showVisionHint && (
            <motion.div
              key="vision-hint"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="truncate">
                    当前模型 <code className="font-mono">{activeModel}</code> 仅支持纯文本，识图请切换视觉模型。
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="underline font-medium flex-shrink-0 hover:opacity-80"
                >
                  去切换
                </button>
              </div>
            </motion.div>
          )}

          {pendingImages.length > 0 && (
            <motion.div
              key="pending-images"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="flex gap-2 flex-wrap"
            >
              {pendingImages.map((img) => (
                <div key={img.id} className="relative group">
                  <img
                    src={img.dataUrl}
                    alt={img.name}
                    className="w-14 h-14 sm:w-16 sm:h-16 object-cover rounded-xl border border-border shadow-sm"
                  />
                  <button
                    type="button"
                    onClick={() => onRemoveImage(img.id)}
                    aria-label="移除图片"
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center shadow-sm active:scale-90 transition-transform"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </motion.div>
          )}

          {pendingAudios.length > 0 && (
            <motion.div
              key="pending-audios"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="flex flex-col gap-2"
            >
              {pendingAudios.map((audio) => {
                if (audio.diarized && audio.segments && audio.segments.length > 0) {
                  const uniqueSpeakers =
                    audio.speakers && audio.speakers.length > 0
                      ? audio.speakers
                      : Array.from(new Set(audio.segments.map((s) => s.speaker_label)));

                  return (
                    <div
                      key={audio.id}
                      className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-2.5 sm:p-3 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Users className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400 flex-shrink-0" />
                          <span className="font-medium truncate max-w-[180px] sm:max-w-[260px]">
                            {audio.filename}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-500/25 flex-shrink-0">
                            {uniqueSpeakers.length} 位说话人 · {audio.segments.length} 段
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          <button
                            type="button"
                            onClick={onGenerateMeetingMinutes}
                            disabled={isStreaming || isTranscribingAudio}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-[11px] font-medium transition-colors active:scale-95 disabled:opacity-50"
                            title="直接基于该多说话人对话生成结构化会议纪要"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>生成会议纪要</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveAudio(audio.id)}
                            aria-label="移除音频"
                            className="p-1 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-muted-foreground">参会人标注:</span>
                        {uniqueSpeakers.map((spk, idx) => (
                          <input
                            key={spk}
                            type="text"
                            value={audio.speakerNameMap?.[spk] ?? spk}
                            placeholder={spk}
                            aria-label={`重命名 ${spk}`}
                            onChange={(e) => {
                              const nextMap = {
                                ...(audio.speakerNameMap || {}),
                                [spk]: e.target.value,
                              };
                              onUpdateAudio(audio.id, {
                                speakerNameMap: nextMap,
                                transcription: formatDiarizedTranscript(
                                  audio.segments || [],
                                  nextMap
                                ),
                              });
                            }}
                            onBlur={(e) => {
                              const trimmed = e.target.value.trim();
                              if (trimmed === e.target.value) return;
                              const nextMap = {
                                ...(audio.speakerNameMap || {}),
                                [spk]: trimmed,
                              };
                              onUpdateAudio(audio.id, {
                                speakerNameMap: nextMap,
                                transcription: formatDiarizedTranscript(
                                  audio.segments || [],
                                  nextMap
                                ),
                              });
                            }}
                            title={`修改「${spk}」的显示名称（例如填参会人姓名）`}
                            className={cn(
                              'w-20 sm:w-24 px-2 py-0.5 rounded-md border text-[11px] font-medium outline-none focus:ring-2 focus:ring-purple-500/40',
                              getSpeakerBadgeStyle(idx)
                            )}
                          />
                        ))}
                      </div>

                      <div className="max-h-24 overflow-y-auto chat-scroll space-y-1 pr-1 text-[11px] text-foreground/90 leading-relaxed">
                        {audio.segments.map((seg, i) => (
                          <div key={`${seg.begin_ms}_${i}`} className="flex items-start gap-1.5">
                            <span className="font-mono text-[10px] text-muted-foreground mt-0.5 flex-shrink-0">
                              {formatMsTimestamp(seg.begin_ms)}
                            </span>
                            <span className="font-medium text-purple-700 dark:text-purple-300 flex-shrink-0">
                              {resolveSpeakerName(seg.speaker_label, audio.speakerNameMap)}:
                            </span>
                            <span className="break-words">{seg.text}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={audio.id}
                    className="relative flex items-center gap-2 pl-2.5 pr-7 py-1.5 rounded-xl border border-border bg-card text-xs max-w-xs"
                  >
                    <Mic className="w-3.5 h-3.5 text-purple-500 flex-shrink-0" />
                    <div className="min-w-0">
                      <div className="font-medium truncate">{audio.filename}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {audio.transcription}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveAudio(audio.id)}
                      aria-label="移除音频"
                      className="absolute top-1.5 right-1.5 text-muted-foreground hover:text-destructive transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground px-0.5">
          <div
            data-tour="model-pill"
            className="flex flex-wrap items-center gap-1.5 min-w-0 rounded-lg"
          >
            <button
              type="button"
              onClick={onOpenSettings}
              title="当前对话模型（点击切换或配置 API Key）"
              className="inline-flex items-center gap-1.5 h-7 px-2 rounded-lg border border-border bg-muted/50 hover:bg-accent text-foreground transition-colors active:scale-95 max-w-[168px] sm:max-w-[230px]"
            >
              <Cpu className="w-3.5 h-3.5 text-indigo-500 flex-shrink-0" />
              <span className="truncate font-medium">{activeModel}</span>
              <span
                className={cn(
                  'inline-flex items-center px-1.5 py-0.5 rounded text-[10px] leading-none flex-shrink-0',
                  isCustomKey
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                    : 'bg-background text-muted-foreground border border-border/70'
                )}
              >
                {isCustomKey ? '自定义' : '演示'}
              </span>
            </button>

            <div
              className="inline-flex items-center h-7 rounded-lg border border-border bg-muted/50 p-0.5 gap-0.5"
              title="当前对话 PDF 解析引擎"
            >
              <FileText className="w-3.5 h-3.5 text-orange-500 ml-1.5 mr-1 flex-shrink-0" />
              <button
                type="button"
                onClick={() => onChangePdfParserMode('pymupdf')}
                className={cn(
                  'h-6 px-2 rounded-md text-[11px] transition-colors',
                  pdfParserMode === 'pymupdf'
                    ? 'bg-background text-foreground shadow-sm font-medium'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                PyMuPDF
              </button>
              <button
                type="button"
                onClick={() => onChangePdfParserMode('mineru')}
                className={cn(
                  'h-6 px-2 rounded-md text-[11px] transition-colors',
                  pdfParserMode === 'mineru'
                    ? 'bg-background text-foreground shadow-sm font-medium'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                MinerU v4
              </button>
            </div>
          </div>
          <span className="hidden sm:inline flex-shrink-0">Enter 发送 · Shift+Enter 换行</span>
        </div>

        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            'rounded-2xl border bg-card shadow-sm transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-ring/30 focus-within:ring-[3px]',
            isDraggingFile ? 'border-blue-500 ring-2 ring-blue-500/30 bg-blue-500/5' : 'border-border'
          )}
        >
          <Textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isStreaming
                ? '智能体正在回复中，可先编辑下一条提问...'
                : '输入问题检索知识库，支持粘贴截图或拖拽 PDF / 图片 / 音频...'
            }
            className="min-h-[42px] max-h-36 resize-none border-0 bg-transparent dark:bg-transparent shadow-none focus-visible:ring-0 focus-visible:border-transparent px-3.5 pt-3 pb-1.5 text-base sm:text-sm leading-relaxed"
          />

          <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => pdfInputRef.current?.click()}
                disabled={pdfProgress.active}
                title="上传 PDF 到当前知识库"
                className="w-8 h-8 rounded-lg text-muted-foreground hover:text-foreground active:scale-95 transition-transform"
              >
                <Paperclip className="w-4 h-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => imageInputRef.current?.click()}
                title="上传图片（手机支持直接拍照）"
                className="w-8 h-8 rounded-lg text-muted-foreground hover:text-foreground active:scale-95 transition-transform"
              >
                <ImageIcon className="w-4 h-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => audioInputRef.current?.click()}
                disabled={isTranscribingAudio || isRecording}
                title="上传音频文件 (Qwen3-ASR)"
                className="w-8 h-8 rounded-lg text-muted-foreground hover:text-foreground active:scale-95 transition-transform"
              >
                <Mic className="w-4 h-4" />
              </Button>
              {canRecord && (
                <Button
                  type="button"
                  variant={isRecording ? 'destructive' : 'ghost'}
                  size="icon"
                  onClick={() => void toggleRecording()}
                  disabled={isTranscribingAudio}
                  title={isRecording ? '停止录音' : '实时麦克风录音转写'}
                  className={cn(
                    'w-8 h-8 rounded-lg active:scale-95 transition-transform',
                    !isRecording && 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  <Radio className={cn('w-4 h-4', isRecording && 'animate-pulse')} />
                </Button>
              )}
              <button
                type="button"
                onClick={onToggleAudioDiarize}
                disabled={isTranscribingAudio || isRecording}
                title={
                  audioDiarize
                    ? '已开启说话人分离（Fun-ASR，适合会议纪要与分角色提问）；点击切回 Qwen3-ASR 单人转写'
                    : '开启说话人分离（Fun-ASR，按发言人分段，可一键生成会议纪要）'
                }
                className={cn(
                  'inline-flex items-center gap-1 h-8 px-2 rounded-lg text-[11px] font-medium border transition-colors active:scale-95 disabled:opacity-50',
                  audioDiarize
                    ? 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/40'
                    : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-accent/60'
                )}
              >
                <Users className="w-3.5 h-3.5 flex-shrink-0" />
                <span>分离说话人</span>
              </button>
            </div>

            {isStreaming ? (
              <Button
                type="button"
                variant="destructive"
                size="icon"
                onClick={onStop}
                aria-label="停止生成"
                title="停止生成"
                className="h-9 w-9 rounded-lg flex-shrink-0 active:scale-95 transition-transform"
              >
                <Square className="w-4 h-4" />
              </Button>
            ) : (
              <Button
                type="button"
                size="icon"
                onClick={onSend}
                disabled={!canSend}
                aria-label="发送消息"
                title="发送消息 (Enter)"
                className="h-9 w-9 rounded-lg bg-blue-600 hover:bg-blue-700 text-white flex-shrink-0 active:scale-95 transition-transform"
              >
                <Send className="w-4 h-4" />
              </Button>
            )}
          </div>
        </div>
      </div>

      <input
        ref={pdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onUploadPdf(f);
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onUploadImage(f);
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept=".mp3,.wav,.m4a,.aac,.ogg,.flac,.webm,audio/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onUploadAudio(f);
        }}
      />
    </div>
  );
}
