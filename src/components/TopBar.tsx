import { Database, HelpCircle } from 'lucide-react';
import { KnowledgeBaseInfo } from '../types';
import { Button } from './ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

interface TopBarProps {
  knowledgeBases: KnowledgeBaseInfo[];
  selectedKbId: string;
  onSelectKb: (kbId: string) => void;
  onOpenKnowledgeManager: () => void;
  onOpenHelp: () => void;
  onKbDropdownOpenChange?: (open: boolean) => void;
}

export function TopBar({
  knowledgeBases,
  selectedKbId,
  onSelectKb,
  onOpenKnowledgeManager,
  onOpenHelp,
  onKbDropdownOpenChange,
}: TopBarProps) {
  const activeKb = knowledgeBases.find((kb) => kb.id === selectedKbId);

  return (
    <div className="min-h-[60px] md:h-[60px] bg-background/70 backdrop-blur-md border-b border-border/70 flex flex-wrap md:flex-nowrap items-center justify-between gap-2 px-3 sm:px-5 py-2.5 md:py-0 relative z-30 flex-shrink-0">
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <Database className="w-4 h-4 text-blue-500 flex-shrink-0" />
        <Select
          value={selectedKbId}
          onValueChange={onSelectKb}
          onOpenChange={onKbDropdownOpenChange}
        >
          <SelectTrigger
            data-tour="kb-select"
            className="flex-1 min-w-0 max-w-[300px] sm:flex-none sm:w-[300px] text-xs sm:text-sm bg-card"
          >
            <SelectValue placeholder="选择知识库" />
          </SelectTrigger>
          <SelectContent>
            {knowledgeBases.map((kb) => (
              <SelectItem key={kb.id} value={kb.id}>
                {kb.name} ({kb.doc_count}文档)
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          variant="outline"
          size="sm"
          onClick={onOpenKnowledgeManager}
          title="上传 PDF 或管理当前知识库文档"
          className="h-9 px-3 text-xs flex-shrink-0 active:scale-95 transition-transform"
        >
          文档管理
        </Button>

        {activeKb && (
          <span className="hidden lg:inline text-xs text-muted-foreground truncate">
            {activeKb.chunk_count} 个可检索切片
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 flex-shrink-0">
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenHelp}
          aria-label="使用指南"
          title="点我查看应用指南"
          className="w-9 h-9 active:scale-95 transition-transform"
        >
          <HelpCircle className="w-4 h-4" />
        </Button>
      </div>
    </div>
  );
}
