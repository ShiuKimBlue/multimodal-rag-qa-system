import {
  BookOpen,
  ChevronLeft,
  Cpu,
  MessageSquare,
  Plus,
  Trash2,
} from 'lucide-react';
import { Conversation } from '../types';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { ScrollArea } from './ui/scroll-area';
import { Separator } from './ui/separator';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { cn } from './ui/utils';

interface SidebarProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
  conversations: Conversation[];
  activeConversationId: string;
  streamingConvIds?: string[];
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  onOpenKnowledgeManager: () => void;
  onOpenSettings: () => void;
  knowledgeBaseCount: number;
}

function SidebarBody({
  isCollapsed,
  conversations,
  activeConversationId,
  streamingConvIds = [],
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onOpenKnowledgeManager,
  onOpenSettings,
  knowledgeBaseCount,
}: Omit<SidebarProps, 'onToggleCollapse' | 'mobileOpen' | 'onMobileOpenChange'>) {
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="h-[60px] px-3 border-b border-border/70 flex items-center flex-shrink-0">
        <Button
          onClick={onNewConversation}
          className={cn(
            'w-full h-9 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-sm active:scale-[0.98] transition-all',
            isCollapsed && 'px-0'
          )}
        >
          <Plus className="w-4 h-4 flex-shrink-0" />
          {!isCollapsed && <span className="ml-2 text-sm">新建对话</span>}
        </Button>
      </div>

      <div className={cn('space-y-1', isCollapsed ? 'p-2' : 'p-3')}>
        {!isCollapsed && (
          <div className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider px-2 pb-1">
            工作台模块
          </div>
        )}
        <Button
          variant="ghost"
          onClick={onOpenKnowledgeManager}
          title={isCollapsed ? '知识库与文档' : undefined}
          className={cn(
            'w-full h-9 text-sm active:scale-[0.98] transition-transform',
            isCollapsed ? 'justify-center px-0' : 'justify-start px-2'
          )}
        >
          <BookOpen className={cn('w-4 h-4 text-blue-500 flex-shrink-0', !isCollapsed && 'mr-2.5')} />
          {!isCollapsed && (
            <>
              <span className="flex-1 text-left">知识库与文档</span>
              <Badge variant="secondary" className="text-[11px] px-1.5 h-5">
                {knowledgeBaseCount}
              </Badge>
            </>
          )}
        </Button>
        <Button
          variant="ghost"
          onClick={onOpenSettings}
          title={isCollapsed ? '模型与 OCR/ASR' : undefined}
          className={cn(
            'w-full h-9 text-sm active:scale-[0.98] transition-transform',
            isCollapsed ? 'justify-center px-0' : 'justify-start px-2'
          )}
        >
          <Cpu className={cn('w-4 h-4 text-indigo-500 flex-shrink-0', !isCollapsed && 'mr-2.5')} />
          {!isCollapsed && <span className="flex-1 text-left">模型与 OCR/ASR</span>}
        </Button>
      </div>

      <div className={isCollapsed ? 'px-2' : 'px-3'}>
        <Separator className="bg-border/60" />
      </div>

      <div className="flex-1 min-h-0 flex flex-col p-3 overflow-hidden">
        {!isCollapsed && (
          <div className="flex items-center justify-between px-2 pb-2">
            <span className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
              对话记录
            </span>
            <Badge variant="outline" className="text-[11px] h-5 px-1.5">
              {conversations.length}
            </Badge>
          </div>
        )}

        <ScrollArea className="flex-1 w-full min-w-0">
          <div className="space-y-1 w-full min-w-0">
            {conversations.map((conv) => {
              const isActive = conv.id === activeConversationId;
              const isConvStreaming = streamingConvIds.includes(conv.id);
              return (
                <div
                  key={conv.id}
                  className={cn(
                    'group w-full max-w-full min-w-0 overflow-hidden flex items-center rounded-lg transition-colors duration-150',
                    isActive
                      ? 'bg-blue-500/10 text-foreground border border-blue-500/25'
                      : 'border border-transparent hover:bg-accent text-muted-foreground hover:text-foreground'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSelectConversation(conv.id)}
                    className={cn(
                      'flex-1 min-w-0 flex items-center text-left p-2.5 overflow-hidden',
                      isCollapsed && 'justify-center px-0'
                    )}
                    title={conv.title}
                  >
                    <div className="relative flex-shrink-0">
                      <MessageSquare className="w-4 h-4 text-blue-500/80" />
                      {isConvStreaming && isCollapsed && (
                        <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-blue-500 animate-pulse ring-2 ring-background" />
                      )}
                    </div>
                    {!isCollapsed && (
                      <div className="ml-2.5 min-w-0 flex-1 overflow-hidden">
                        <div className="text-xs font-medium truncate text-foreground">
                          {conv.title}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5 flex items-center gap-1.5 truncate">
                          <span>{conv.messages.length} 条消息</span>
                          {isConvStreaming && (
                            <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-medium">
                              <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                              生成中
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </button>

                  {!isCollapsed && conversations.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteConversation(conv.id);
                      }}
                      aria-label="删除对话"
                      title="删除对话"
                      className={cn(
                        'flex-shrink-0 mr-1.5 p-1.5 rounded-md hover:bg-destructive/15 hover:text-destructive transition-all active:scale-95 focus:opacity-100',
                        isActive ? 'opacity-65 md:group-hover:opacity-100' : 'opacity-75 md:opacity-0 md:group-hover:opacity-100'
                      )}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  const { isCollapsed, onToggleCollapse, mobileOpen, onMobileOpenChange, ...bodyProps } = props;

  return (
    <>
      {/* 桌面与平板横屏可折叠侧边栏 */}
      <aside
        className={cn(
          'hidden md:flex flex-col h-full bg-card/65 backdrop-blur-xl border-r border-border relative z-40 [transition:width_280ms_cubic-bezier(0.32,0.72,0,1)] flex-shrink-0',
          isCollapsed ? 'w-16' : 'w-72'
        )}
      >
        <Button
          variant="outline"
          size="icon"
          onClick={onToggleCollapse}
          aria-label={isCollapsed ? '展开侧边栏' : '收起侧边栏'}
          className="absolute -right-3 top-[18px] z-40 w-6 h-6 rounded-full bg-background shadow-md border-border active:scale-95 transition-transform"
        >
          <ChevronLeft
            className={cn(
              'w-3.5 h-3.5 transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]',
              isCollapsed && 'rotate-180'
            )}
          />
        </Button>

        <div className="flex-1 min-h-0 w-full overflow-hidden">
          <SidebarBody isCollapsed={isCollapsed} {...bodyProps} />
        </div>
      </aside>

      {/* 手机竖屏抽屉式侧边栏 */}
      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent side="left" className="w-[82vw] max-w-[320px] p-0 flex flex-col">
          <SheetHeader className="h-[60px] px-4 border-b border-border/70 flex justify-center">
            <SheetTitle className="text-sm font-semibold text-left">导航与历史记录</SheetTitle>
          </SheetHeader>
          <div className="flex-1 min-h-0">
            <SidebarBody
              isCollapsed={false}
              {...bodyProps}
              onSelectConversation={(id) => {
                bodyProps.onSelectConversation(id);
                onMobileOpenChange(false);
              }}
              onNewConversation={() => {
                bodyProps.onNewConversation();
                onMobileOpenChange(false);
              }}
              onOpenKnowledgeManager={() => {
                bodyProps.onOpenKnowledgeManager();
                onMobileOpenChange(false);
              }}
              onOpenSettings={() => {
                bodyProps.onOpenSettings();
                onMobileOpenChange(false);
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
