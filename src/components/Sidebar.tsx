import {
  BookOpen,
  ChevronLeft,
  Cpu,
  HelpCircle,
  MessageSquare,
  Plus,
  Settings,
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
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onDeleteConversation: (id: string) => void;
  onOpenKnowledgeManager: () => void;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  knowledgeBaseCount: number;
}

function SidebarBody({
  isCollapsed,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  onDeleteConversation,
  onOpenKnowledgeManager,
  onOpenSettings,
  onOpenHelp,
  knowledgeBaseCount,
}: Omit<SidebarProps, 'onToggleCollapse' | 'mobileOpen' | 'onMobileOpenChange'>) {
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="p-3 border-b border-border/60">
        <Button
          onClick={onNewConversation}
          className={cn(
            'w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white shadow-sm active:scale-[0.98] transition-all',
            isCollapsed && 'px-0'
          )}
        >
          <Plus className="w-4 h-4 flex-shrink-0" />
          {!isCollapsed && <span className="ml-2 text-sm">新建对话</span>}
        </Button>
      </div>

      {!isCollapsed && (
        <div className="p-3 space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground uppercase tracking-wider px-2 pb-1">
            工作台模块
          </div>
          <Button
            variant="ghost"
            onClick={onOpenKnowledgeManager}
            className="w-full justify-start h-9 px-2 text-sm active:scale-[0.98] transition-transform"
          >
            <BookOpen className="w-4 h-4 text-blue-500 mr-2.5" />
            <span className="flex-1 text-left">知识库与文档</span>
            <Badge variant="secondary" className="text-[11px] px-1.5 h-5">
              {knowledgeBaseCount}
            </Badge>
          </Button>
          <Button
            variant="ghost"
            onClick={onOpenSettings}
            className="w-full justify-start h-9 px-2 text-sm active:scale-[0.98] transition-transform"
          >
            <Cpu className="w-4 h-4 text-indigo-500 mr-2.5 flex-shrink-0" />
            <span className="flex-1 text-left">模型与 OCR/ASR</span>
          </Button>
        </div>
      )}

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
                    <MessageSquare className="w-4 h-4 flex-shrink-0 text-blue-500/80" />
                    {!isCollapsed && (
                      <div className="ml-2.5 min-w-0 flex-1 overflow-hidden">
                        <div className="text-xs font-medium truncate text-foreground">
                          {conv.title}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5 truncate">
                          {conv.messages.length} 条消息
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

      <div className="p-3 border-t border-border/60 space-y-1">
        <Button
          variant="ghost"
          onClick={onOpenSettings}
          className={cn('w-full justify-start h-9 text-sm', isCollapsed && 'justify-center px-0')}
        >
          <Settings className="w-4 h-4 flex-shrink-0" />
          {!isCollapsed && <span className="ml-2.5">系统设置</span>}
        </Button>
        <Button
          variant="ghost"
          onClick={onOpenHelp}
          className={cn('w-full justify-start h-9 text-sm', isCollapsed && 'justify-center px-0')}
        >
          <HelpCircle className="w-4 h-4 flex-shrink-0" />
          {!isCollapsed && <span className="ml-2.5">使用指南</span>}
        </Button>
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
          className="absolute -right-3 top-5 z-40 w-6 h-6 rounded-full bg-background shadow-md border-border active:scale-95 transition-transform"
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
          <SheetHeader className="px-4 py-3 border-b border-border">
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
              onOpenHelp={() => {
                bodyProps.onOpenHelp();
                onMobileOpenChange(false);
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
