import { Database, HelpCircle, Settings, Sparkles } from 'lucide-react';
import { KnowledgeBaseInfo, UserProviderSettings } from '../types';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

interface TopBarProps {
  knowledgeBases: KnowledgeBaseInfo[];
  selectedKbId: string;
  onSelectKb: (kbId: string) => void;
  providerSettings: UserProviderSettings;
  onOpenKnowledgeManager: () => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
}

export function TopBar({
  knowledgeBases,
  selectedKbId,
  onSelectKb,
  providerSettings,
  onOpenKnowledgeManager,
  onOpenSettings,
  onOpenHelp,
}: TopBarProps) {
  const activeKb = knowledgeBases.find((kb) => kb.id === selectedKbId);
  const isCustomKey = Boolean(providerSettings.llmApiKey.trim());

  return (
    <div className="min-h-12 bg-background/70 backdrop-blur-md border-b border-border flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-2 relative z-30 flex-shrink-0">
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <Database className="w-4 h-4 text-blue-500 flex-shrink-0" />
        <Select value={selectedKbId} onValueChange={onSelectKb}>
          <SelectTrigger className="h-8 w-full max-w-[230px] sm:w-[240px] text-xs sm:text-sm bg-card">
            <SelectValue placeholder="选择知识库" />
          </SelectTrigger>
          <SelectContent>
            {knowledgeBases.map((kb) => (
              <SelectItem key={kb.id} value={kb.id}>
                <span className="truncate">
                  {kb.name} ({kb.doc_count}文档)
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          variant="outline"
          size="sm"
          onClick={onOpenKnowledgeManager}
          className="h-8 px-2.5 text-xs flex-shrink-0 active:scale-95 transition-transform"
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
        <button
          type="button"
          onClick={onOpenSettings}
          className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-border bg-card hover:bg-accent text-xs transition-colors active:scale-95"
          title="点击切换模型与配置 API Key"
        >
          <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
          <span className="max-w-[110px] sm:max-w-[160px] truncate font-medium">
            {providerSettings.llmModel}
          </span>
          <Badge variant="secondary" className="hidden sm:inline-flex text-[10px] px-1.5 py-0">
            {isCustomKey ? '自定义Key' : '演示模式'}
          </Badge>
        </button>

        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenSettings}
          aria-label="模型与 API 设置"
          className="w-8 h-8 active:scale-95 transition-transform"
        >
          <Settings className="w-4 h-4" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenHelp}
          aria-label="使用帮助"
          className="w-8 h-8 active:scale-95 transition-transform"
        >
          <HelpCircle className="w-4 h-4" />
        </Button>
      </div>
    </div>
  );
}
