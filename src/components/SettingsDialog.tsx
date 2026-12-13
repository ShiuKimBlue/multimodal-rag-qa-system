import { useEffect, useRef, useState } from 'react';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import { DEFAULT_PROVIDER_SETTINGS, PROVIDER_PRESETS } from '../config/site';
import { PdfParserMode, UserProviderSettings } from '../types';
import { Alert, AlertDescription } from './ui/alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { cn } from './ui/utils';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: UserProviderSettings;
  onSave: (next: UserProviderSettings) => void;
}

export function SettingsDialog({ open, onOpenChange, settings, onSave }: SettingsDialogProps) {
  const [draft, setDraft] = useState<UserProviderSettings>(settings);
  const wasOpenRef = useRef(false);

  // 仅在弹窗由关闭转为打开时初始化草稿，防止后台流式输出触发父组件重渲染清空输入内容
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDraft(settings);
    }
    wasOpenRef.current = open;
  }, [open, settings]);

  const normalizedUrl = draft.llmBaseUrl.trim().replace(/\/+$/, '');
  const matchedSpecificPreset = PROVIDER_PRESETS.find(
    (p) => p.id !== 'openai' && normalizedUrl === p.baseUrl
  );
  const activePreset =
    matchedSpecificPreset || PROVIDER_PRESETS.find((p) => p.id === 'openai');

  const applyPreset = (presetId: string) => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setDraft((prev) => ({
      ...prev,
      llmBaseUrl: preset.baseUrl,
      llmModel: preset.models[0] ?? prev.llmModel,
    }));
  };

  const handleSave = () => {
    onSave(draft);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-xl max-h-[88vh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>模型与多模态 API 设置</DialogTitle>
          <DialogDescription>
            支持 DeepSeek、美团 LongCat 及 OpenAI 兼容模式（任意中转站）；留空则使用后端演示配额。
          </DialogDescription>
        </DialogHeader>

        <Alert className="bg-emerald-500/10 border-emerald-500/25 text-xs">
          <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          <AlertDescription className="text-xs leading-relaxed">
            密钥仅保存在当前浏览器 <code className="font-mono">localStorage</code> 中，仅随请求透传至后端内存临时使用，绝不落盘、不写入数据库或日志。
          </AlertDescription>
        </Alert>

        <Tabs defaultValue="llm" className="w-full">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="llm" className="text-xs sm:text-sm">对话 / 视觉</TabsTrigger>
            <TabsTrigger value="ocr" className="text-xs sm:text-sm">PDF &amp; 向量</TabsTrigger>
            <TabsTrigger value="asr" className="text-xs sm:text-sm">语音识别</TabsTrigger>
          </TabsList>

          <TabsContent value="llm" className="space-y-3 pt-3">
            <div className="space-y-1.5">
              <Label className="text-xs">快速选择服务商预设</Label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {PROVIDER_PRESETS.map((preset) => {
                  const selected =
                    preset.id === 'openai'
                      ? !matchedSpecificPreset
                      : normalizedUrl === preset.baseUrl;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset.id)}
                      className={cn(
                        'p-2.5 rounded-lg border text-left transition-colors active:scale-[0.99]',
                        selected
                          ? 'border-blue-500 bg-blue-500/10'
                          : 'border-border bg-card hover:bg-accent/60'
                      )}
                    >
                      <div className="text-xs font-medium">{preset.label}</div>
                      <div className="text-[10px] text-muted-foreground truncate mt-0.5">
                        {preset.models.length > 0 ? preset.models.join(' / ') : '自定义'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-base-url" className="text-xs">Base URL (OpenAI 兼容地址)</Label>
              <Input
                id="llm-base-url"
                value={draft.llmBaseUrl}
                onChange={(e) => setDraft({ ...draft, llmBaseUrl: e.target.value })}
                placeholder="https://api.longcat.chat/openai"
                className="text-base sm:text-xs font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-model" className="text-xs">模型 ID</Label>
              <Input
                id="llm-model"
                value={draft.llmModel}
                onChange={(e) => setDraft({ ...draft, llmModel: e.target.value })}
                placeholder="LongCat-2.5 / deepseek-flash / 自定义模型 ID"
                className="text-base sm:text-xs font-mono"
              />
              {activePreset && activePreset.models.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {activePreset.models.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setDraft({ ...draft, llmModel: m })}
                      className={cn(
                        'px-2 py-0.5 rounded-full text-[11px] font-mono border transition-colors',
                        draft.llmModel === m
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-muted/60 text-muted-foreground border-border hover:text-foreground'
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-api-key" className="text-xs">API Key（留空走演示默认 Key）</Label>
              <Input
                id="llm-api-key"
                type="password"
                value={draft.llmApiKey}
                onChange={(e) => setDraft({ ...draft, llmApiKey: e.target.value })}
                placeholder="sk-..."
                className="text-base sm:text-xs font-mono"
              />
            </div>
          </TabsContent>

          <TabsContent value="ocr" className="space-y-3 pt-3">
            <div className="space-y-1.5">
              <Label className="text-xs">默认 PDF 解析引擎</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(
                  [
                    {
                      mode: 'pymupdf' as PdfParserMode,
                      title: 'PyMuPDF (默认快通道)',
                      desc: '毫秒级直读原生 PDF 文本与精确页码，免费无幻觉',
                    },
                    {
                      mode: 'mineru' as PdfParserMode,
                      title: 'MinerU v4 (高精度通道)',
                      desc: '云端版面分析与 OCR，擅长扫描件、复杂跨页表格',
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.mode}
                    type="button"
                    onClick={() => setDraft({ ...draft, pdfParserMode: item.mode })}
                    className={cn(
                      'p-2.5 rounded-lg border text-left transition-colors',
                      draft.pdfParserMode === item.mode
                        ? 'border-blue-500 bg-blue-500/10'
                        : 'border-border bg-card hover:bg-accent/60'
                    )}
                  >
                    <div className="text-xs font-medium">{item.title}</div>
                    <div className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                      {item.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mineru-key" className="text-xs">MinerU v4 API Token</Label>
              <Input
                id="mineru-key"
                type="password"
                value={draft.mineruApiKey}
                onChange={(e) => setDraft({ ...draft, mineruApiKey: e.target.value })}
                placeholder="在 mineru.net 申请的 API Token"
                className="text-base sm:text-xs font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mineru-url" className="text-xs">MinerU Base URL</Label>
              <Input
                id="mineru-url"
                value={draft.mineruBaseUrl}
                onChange={(e) => setDraft({ ...draft, mineruBaseUrl: e.target.value })}
                placeholder="https://mineru.net"
                className="text-base sm:text-xs font-mono"
              />
            </div>

            <div className="pt-2 border-t border-border space-y-2">
              <div className="text-xs font-medium">Embedding 向量模型（可选；留空自动退化为纯 BM25 关键词检索）</div>
              <Input
                value={draft.embeddingBaseUrl}
                onChange={(e) => setDraft({ ...draft, embeddingBaseUrl: e.target.value })}
                placeholder="Embedding Base URL"
                className="text-base sm:text-xs font-mono"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={draft.embeddingModel}
                  onChange={(e) => setDraft({ ...draft, embeddingModel: e.target.value })}
                  placeholder="text-embedding-3-small"
                  className="text-base sm:text-xs font-mono"
                />
                <Input
                  type="password"
                  value={draft.embeddingApiKey}
                  onChange={(e) => setDraft({ ...draft, embeddingApiKey: e.target.value })}
                  placeholder="Embedding API Key"
                  className="text-base sm:text-xs font-mono"
                />
              </div>
            </div>
          </TabsContent>

          <TabsContent value="asr" className="space-y-3 pt-3">
            <p className="text-xs text-muted-foreground leading-relaxed">
              常规语音使用 <strong>Qwen3-ASR</strong>（OpenAI 兼容 <code className="font-mono">input_audio</code>），精准识别普通话、粤语及普粤混合；若在输入框下方勾选<strong>「分离说话人」</strong>，将自动走阿里云百炼 <code className="font-mono">fun-asr</code> 异步通道（共用此处 API Key）完成多角色分离，方便直接生成会议纪要。
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="asr-url" className="text-xs">ASR 兼容 Base URL</Label>
              <Input
                id="asr-url"
                value={draft.asrBaseUrl}
                onChange={(e) => setDraft({ ...draft, asrBaseUrl: e.target.value })}
                placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                className="text-base sm:text-xs font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="asr-model" className="text-xs">ASR 模型名称</Label>
              <Input
                id="asr-model"
                value={draft.asrModel}
                onChange={(e) => setDraft({ ...draft, asrModel: e.target.value })}
                placeholder="qwen3-asr-flash"
                className="text-base sm:text-xs font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="asr-key" className="text-xs">ASR API Key</Label>
              <Input
                id="asr-key"
                type="password"
                value={draft.asrApiKey}
                onChange={(e) => setDraft({ ...draft, asrApiKey: e.target.value })}
                placeholder="sk-..."
                className="text-base sm:text-xs font-mono"
              />
            </div>
          </TabsContent>
        </Tabs>

        <div className="flex items-center justify-between pt-3 border-t border-border">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDraft(DEFAULT_PROVIDER_SETTINGS)}
            className="gap-1.5 text-xs"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>恢复默认</span>
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="button" size="sm" onClick={handleSave}>
              保存设置
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
