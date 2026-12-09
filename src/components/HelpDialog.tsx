import { Compass } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

interface HelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  langchainVersion?: string;
  onReplayTour?: () => void;
}

export function HelpDialog({ open, onOpenChange, langchainVersion, onReplayTour }: HelpDialogProps) {
  const lcVersionText =
    langchainVersion && langchainVersion !== 'unknown'
      ? `LangChain v${langchainVersion}`
      : 'LangChain';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-md p-5">
        <DialogHeader>
          <DialogTitle>使用指南</DialogTitle>
          <DialogDescription>
            基于 {lcVersionText} 的多模态 RAG 智能问答与溯源工作台
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs sm:text-sm">
          <div>
            <h4 className="font-medium mb-1.5">1. 持久化知识库与 PDF 解析</h4>
            <ul className="text-muted-foreground space-y-1 leading-relaxed">
              <li>
                • 默认内置「电梯加装业务演示库」与「服装电商AIGC中台演示库」，点击主页中央图标可展开/收起演示提问，回答支持精确页码{' '}
                <code className="font-mono text-[11px] bg-muted px-1 py-0.5 rounded">[n]</code>{' '}
                角标溯源。
              </li>
              <li>
                • 支持上传新 PDF：常规电子版推荐 <strong>PyMuPDF</strong>（秒级解析）；扫描件或复杂跨页表格请切为{' '}
                <strong>MinerU v4</strong>。
              </li>
            </ul>
          </div>

          <div>
            <h4 className="font-medium mb-1.5">2. 多模态输入（图片 &amp; 普粤混合音频）</h4>
            <ul className="text-muted-foreground space-y-1 leading-relaxed">
              <li>
                • 图片：支持 PNG / JPG / WebP（移动端也可直接拍照上传；需使用视觉模型如 deepseek-flash / LongCat-2.5 或自定义视觉模型）。
              </li>
              <li>
                • 音频：支持 MP3 / WAV / M4A / OGG / FLAC / WebM；默认 <strong>Qwen3-ASR</strong>{' '}
                识普粤混合，勾选「分离说话人」走百炼 <strong>Fun-ASR</strong>{' '}
                多角色转写，支持参会人改名、一键生成会议纪要并结合知识库核对标注引用。
              </li>
            </ul>
          </div>

          <div>
            <h4 className="font-medium mb-1.5">3. 快捷键、重试与多对话</h4>
            <ul className="text-muted-foreground space-y-1 leading-relaxed">
              <li>• Enter：发送消息 · Shift + Enter：换行；生成中点击红色停止按钮可随时中断。</li>
              <li>• 支持多对话后台独立流式生成；助手末条回复左下角支持一键复制与重试。</li>
            </ul>
          </div>

          {onReplayTour && (
            <div className="pt-2 border-t border-border flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onReplayTour();
                }}
                className="h-8 text-xs gap-1.5"
              >
                <Compass className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                重新播放功能引导
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
