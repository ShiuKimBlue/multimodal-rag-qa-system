import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

interface HelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  langchainVersion?: string;
}

export function HelpDialog({ open, onOpenChange, langchainVersion }: HelpDialogProps) {
  const lcVersionText =
    langchainVersion && langchainVersion !== 'unknown'
      ? `LangChain v${langchainVersion}`
      : 'LangChain 1.5 (1.x)';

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
              <li>• 默认内置「电梯加装业务演示库」，打开即问，支持精确页码 `[n]` 角标溯源。</li>
              <li>• 支持上传新 PDF：常规电子版推荐 <strong>PyMuPDF</strong>（秒级解析）；扫描件或复杂跨页表格请切为 <strong>MinerU v4</strong>。</li>
            </ul>
          </div>

          <div>
            <h4 className="font-medium mb-1.5">2. 多模态输入（图片 &amp; 普粤混合音频）</h4>
            <ul className="text-muted-foreground space-y-1 leading-relaxed">
              <li>• 图片：支持 PNG / JPG / WebP（手机扫码可直接拍照上传；需使用视觉模型如 deepseek-flash / LongCat-2.5 或自定义视觉模型）。</li>
              <li>• 音频：支持 MP3 / WAV / M4A / OGG / FLAC / WebM；默认 <strong>Qwen3-ASR</strong> 识普粤混合，勾选「分离说话人」走百炼 <strong>Fun-ASR</strong> 多角色转写，支持一键生成会议纪要与分角色追问。</li>
            </ul>
          </div>

          <div>
            <h4 className="font-medium mb-1.5">3. 快捷键与中断</h4>
            <ul className="text-muted-foreground space-y-1">
              <li>• Enter：发送消息 · Shift + Enter：换行</li>
              <li>• 生成中点击红色停止按钮可立即中断流式响应</li>
            </ul>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
