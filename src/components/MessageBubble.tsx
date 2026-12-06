import { ReactNode, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Bot, Check, Copy, FileSearch, Mic, RotateCcw, User, Users } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChatMessage, ReferenceItem } from '../types';
import { formatMsTimestamp, getSpeakerBadgeStyle, resolveSpeakerName } from '../utils/audio';
import { CitationBadge } from './CitationBadge';
import { Avatar, AvatarFallback } from './ui/avatar';
import { Badge } from './ui/badge';
import { cn } from './ui/utils';

interface MessageBubbleProps {
  message: ChatMessage;
  canRetry?: boolean;
  onRetry?: () => void;
  onReferenceClick: (references: ReferenceItem[], clicked: ReferenceItem) => void;
  onPreviewImage?: (dataUrl: string, name: string) => void;
}

function transformCitationsOutsideCode(markdownText: string): string {
  if (!markdownText) return '';
  const segments = markdownText.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((segment) => {
      if (segment.startsWith('```') || segment.startsWith('`')) {
        return segment;
      }
      return segment.replace(/\[(\d+)\](?!\()/g, '[$1](#cite-$1)');
    })
    .join('');
}

function extractTextFromReactNode(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromReactNode).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return extractTextFromReactNode(props?.children);
  }
  return '';
}

function CodeBlock({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const langMatch = className?.match(/language-([\w-]+)/);
  const lang = langMatch ? langMatch[1] : 'text';
  const rawCode = extractTextFromReactNode(children).replace(/\n$/, '');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="my-2.5 rounded-xl border border-border bg-muted/60 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-border/70 bg-muted/80 text-[11px] text-muted-foreground">
        <span className="font-mono uppercase tracking-wider">{lang}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed font-mono">{children}</pre>
    </div>
  );
}

export function MessageBubble({
  message,
  canRetry = false,
  onRetry,
  onReferenceClick,
  onPreviewImage,
}: MessageBubbleProps) {
  const [copiedMsg, setCopiedMsg] = useState(false);
  const isUser = message.role === 'user';
  const references = message.references || [];

  const preparedMarkdown = useMemo(
    () => (isUser ? message.content : transformCitationsOutsideCode(message.content)),
    [isUser, message.content]
  );

  const timeText = useMemo(() => {
    try {
      return new Date(message.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }, [message.timestamp]);

  const handleCopyMessage = async () => {
    if (!message.content) return;
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedMsg(true);
      setTimeout(() => setCopiedMsg(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className={cn('flex gap-2.5 sm:gap-3 mb-4', isUser && 'flex-row-reverse')}
    >
      <Avatar className="w-8 h-8 flex-shrink-0 mt-0.5">
        <AvatarFallback
          className={cn(
            isUser
              ? 'bg-secondary text-secondary-foreground'
              : 'bg-gradient-to-br from-blue-600 to-indigo-600 text-white'
          )}
        >
          {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
        </AvatarFallback>
      </Avatar>

      <div
        className={cn(
          'max-w-[88%] sm:max-w-[78%] rounded-2xl px-3.5 py-2.5 sm:px-4 sm:py-3 text-sm leading-relaxed shadow-sm',
          isUser
            ? 'bg-blue-600 text-white rounded-tr-sm'
            : 'bg-card/95 text-card-foreground border border-border rounded-tl-sm backdrop-blur-md'
        )}
      >
        {!isUser && (
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <Badge
              variant="secondary"
              className="text-[11px] bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20"
            >
              RAG Agent
            </Badge>
            {typeof message.retrievedCount === 'number' && message.retrievedCount > 0 && (
              <Badge variant="outline" className="text-[11px] gap-1 text-muted-foreground">
                <FileSearch className="w-3 h-3" />
                召回 {message.retrievedCount} 片段
              </Badge>
            )}
            {timeText && <span className="text-[11px] text-muted-foreground">{timeText}</span>}
          </div>
        )}

        {message.audios && message.audios.length > 0 && (
          <div className="space-y-2 mb-2">
            {message.audios.map((audio) => {
              if (audio.diarized && audio.segments && audio.segments.length > 0) {
                const speakerCount =
                  audio.speakers?.length ||
                  new Set(audio.segments.map((s) => s.speaker_label)).size;

                return (
                  <div
                    key={audio.id}
                    className={cn(
                      'p-2.5 rounded-xl border text-xs space-y-2',
                      isUser
                        ? 'bg-white/12 border-white/20 text-white'
                        : 'bg-muted/60 border-border text-foreground'
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-1.5 font-medium">
                      <Users className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="truncate">{audio.filename}</span>
                      <span className="opacity-75 text-[11px]">
                        · Fun-ASR 说话人分离 ({speakerCount} 人 / {audio.segments.length} 段)
                      </span>
                    </div>
                    <div className="max-h-48 overflow-y-auto chat-scroll space-y-1.5 pr-1">
                      {audio.segments.map((seg, i) => (
                        <div key={`${seg.begin_ms}_${i}`} className="flex items-start gap-1.5 leading-relaxed">
                          <span
                            className={cn(
                              'px-1.5 py-0.5 rounded border text-[10px] font-medium flex-shrink-0 mt-0.5',
                              getSpeakerBadgeStyle(seg.speaker_id, isUser)
                            )}
                          >
                            {resolveSpeakerName(seg.speaker_label, audio.speakerNameMap)}
                          </span>
                          <span className="font-mono text-[10px] opacity-70 mt-0.5 flex-shrink-0">
                            {formatMsTimestamp(seg.begin_ms)}
                          </span>
                          <span className="opacity-95 break-words">{seg.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={audio.id}
                  className={cn(
                    'p-2.5 rounded-xl border text-xs',
                    isUser
                      ? 'bg-white/12 border-white/20 text-white'
                      : 'bg-muted/60 border-border text-foreground'
                  )}
                >
                  <div className="flex items-center gap-1.5 font-medium mb-1">
                    <Mic className="w-3.5 h-3.5" />
                    <span className="truncate">{audio.filename}</span>
                    <span className="opacity-75">· Qwen3-ASR</span>
                  </div>
                  <p className="opacity-95 leading-relaxed">“{audio.transcription}”</p>
                </div>
              );
            })}
          </div>
        )}

        {message.images && message.images.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2">
            {message.images.map((img) => (
              <button
                key={img.id}
                type="button"
                onClick={() => onPreviewImage?.(img.dataUrl, img.name)}
                className="group relative rounded-xl overflow-hidden border border-white/20 shadow-sm focus:outline-none"
                title="点击放大查看图片"
              >
                <img
                  src={img.dataUrl}
                  alt={img.name}
                  className="max-w-[200px] max-h-44 object-cover group-hover:scale-[1.02] transition-transform"
                />
              </button>
            ))}
          </div>
        )}

        {!isUser && message.isStreaming && !message.content && message.statusText && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-1">
            <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping" />
            <span>{message.statusText}</span>
          </div>
        )}

        {isUser ? (
          message.content && <div className="whitespace-pre-wrap break-words">{message.content}</div>
        ) : (
          preparedMarkdown && (
            <div className="max-w-none break-words">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ href, children }) => {
                    if (href && href.startsWith('#cite-')) {
                      const num = Number(href.slice(6));
                      const matched = references.find((r) => r.id === num);
                      return (
                        <CitationBadge
                          number={num}
                          active={Boolean(matched)}
                          onClick={() => {
                            if (matched) onReferenceClick(references, matched);
                          }}
                        />
                      );
                    }
                    return (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 dark:text-blue-400 underline underline-offset-2"
                      >
                        {children}
                      </a>
                    );
                  },
                  h1: ({ children }) => <h1 className="text-base font-bold mt-3 mb-1.5 first:mt-0">{children}</h1>,
                  h2: ({ children }) => <h2 className="text-sm font-semibold mt-3 mb-1.5 first:mt-0">{children}</h2>,
                  h3: ({ children }) => <h3 className="text-sm font-medium mt-2 mb-1 first:mt-0">{children}</h3>,
                  blockquote: ({ children }) => (
                    <blockquote className="border-l-2 border-blue-500/60 pl-3 my-2 text-muted-foreground italic">
                      {children}
                    </blockquote>
                  ),
                  strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
                  hr: () => <hr className="my-3 border-border" />,
                  p: ({ children }) => <p className="mb-2 last:mb-0 leading-relaxed">{children}</p>,
                  ul: ({ children }) => <ul className="my-2 ml-4 list-disc space-y-1">{children}</ul>,
                  ol: ({ children }) => <ol className="my-2 ml-4 list-decimal space-y-1">{children}</ol>,
                  table: ({ children }) => (
                    <div className="overflow-x-auto my-2 rounded-lg border border-border">
                      <table className="w-full text-xs border-collapse">{children}</table>
                    </div>
                  ),
                  th: ({ children }) => (
                    <th className="border-b border-border bg-muted/60 px-2.5 py-1.5 text-left font-medium">
                      {children}
                    </th>
                  ),
                  td: ({ children }) => (
                    <td className="border-b border-border/60 px-2.5 py-1.5">{children}</td>
                  ),
                  pre: ({ children }) => {
                    const childProps =
                      children && typeof children === 'object' && 'props' in children
                        ? (children as { props?: { className?: string } }).props
                        : undefined;
                    return <CodeBlock className={childProps?.className}>{children}</CodeBlock>;
                  },
                  code: ({ className, children, ...props }) => (
                    <code
                      className={cn('rounded bg-muted px-1 py-0.5 font-mono text-xs', className)}
                      {...props}
                    >
                      {children}
                    </code>
                  ),
                }}
              >
                {preparedMarkdown}
              </ReactMarkdown>
            </div>
          )
        )}

        {/* 引用汇总 + 复制 / 重试操作栏 */}
        {!isUser && !message.isStreaming && (references.length > 0 || message.content) && (
          <div className="mt-3 pt-2.5 border-t border-border/70 space-y-2">
            {references.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground mr-0.5">参考依据:</span>
                {references.map((ref) => (
                  <button
                    key={ref.id}
                    type="button"
                    onClick={() => onReferenceClick(references, ref)}
                    className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-muted hover:bg-accent text-foreground border border-border/70 transition-colors active:scale-95"
                  >
                    <span className="font-semibold text-blue-600 dark:text-blue-400">
                      [{ref.id}]
                    </span>
                    <span className="max-w-[130px] truncate">{ref.source}</span>
                    <span className="text-muted-foreground">P.{ref.page}</span>
                  </button>
                ))}
              </div>
            )}

            {message.content && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleCopyMessage()}
                  title="复制回答"
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors px-1.5 py-0.5 rounded-md hover:bg-muted active:scale-95"
                >
                  {copiedMsg ? (
                    <Check className="w-3 h-3 text-emerald-500" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedMsg ? '已复制' : '复制'}</span>
                </button>

                {canRetry && onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    title="重新生成回答"
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors px-1.5 py-0.5 rounded-md hover:bg-muted active:scale-95"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>重试</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {!isUser && message.isStreaming && (
          <div className="flex items-center gap-1 mt-2">
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse [animation-delay:150ms]" />
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse [animation-delay:300ms]" />
          </div>
        )}
      </div>
    </motion.div>
  );
}
