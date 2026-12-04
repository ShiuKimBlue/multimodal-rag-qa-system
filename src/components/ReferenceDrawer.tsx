import { BookOpen, FileText } from 'lucide-react';
import { ReferenceItem } from '../types';
import { Badge } from './ui/badge';
import { ScrollArea } from './ui/scroll-area';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { cn } from './ui/utils';

interface ReferenceDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  references: ReferenceItem[];
  selectedReference?: ReferenceItem;
  onSelectReference: (ref: ReferenceItem) => void;
}

export function ReferenceDrawer({
  isOpen,
  onClose,
  references,
  selectedReference,
  onSelectReference,
}: ReferenceDrawerProps) {
  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="bottom"
        className="h-[82vh] md:h-[60vh] rounded-t-2xl p-4 sm:p-6 flex flex-col"
      >
        <SheetHeader className="pb-3 border-b border-border flex-shrink-0">
          <SheetTitle className="flex items-center gap-2 text-sm sm:text-base text-left">
            <BookOpen className="w-4 h-4 text-blue-500 flex-shrink-0" />
            <span>引用溯源证据（共 {references.length} 条）</span>
          </SheetTitle>
        </SheetHeader>

        {/* 手机竖屏：顶部横向胶囊切换，下方全高展示原文 */}
        <div className="md:hidden flex gap-1.5 overflow-x-auto no-scrollbar py-2.5 flex-shrink-0">
          {references.map((ref) => {
            const active = selectedReference?.id === ref.id;
            return (
              <button
                key={ref.id}
                type="button"
                onClick={() => onSelectReference(ref)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs border whitespace-nowrap transition-colors active:scale-95',
                  active
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-card text-foreground border-border'
                )}
              >
                <span className="font-semibold">[{ref.id}]</span>
                <span className="max-w-[140px] truncate">{ref.source}</span>
                <span className="opacity-80">P.{ref.page}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-4 md:pt-3">
          {/* 桌面 / 平板横屏左侧引用列表 */}
          <div className="hidden md:block md:w-5/12 md:h-full md:border-r md:pr-3 flex-shrink-0">
            <ScrollArea className="h-full">
              <div className="space-y-2 pr-1">
                {references.map((ref) => {
                  const active = selectedReference?.id === ref.id;
                  return (
                    <button
                      key={ref.id}
                      type="button"
                      onClick={() => onSelectReference(ref)}
                      className={cn(
                        'w-full text-left p-3 rounded-xl border transition-all active:scale-[0.99]',
                        active
                          ? 'border-blue-500 bg-blue-500/10 shadow-sm'
                          : 'border-border bg-card hover:bg-accent/50'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-medium text-sm truncate text-foreground">
                          [{ref.id}] {ref.source}
                        </span>
                        <Badge variant="outline" className="text-[11px] flex-shrink-0">
                          第 {ref.page} 页
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                        {ref.text}
                      </p>
                    </button>
                  );
                })}
              </div>
            </ScrollArea>
          </div>

          {/* 原文内容预览区 */}
          <div className="flex-1 min-h-0 flex flex-col">
            {selectedReference ? (
              <div className="flex-1 min-h-0 flex flex-col bg-muted/40 rounded-xl border border-border p-3.5 sm:p-4">
                <div className="flex flex-wrap items-center gap-2 pb-2.5 border-b border-border/70 flex-shrink-0">
                  <FileText className="w-4 h-4 text-blue-500" />
                  <h3 className="font-semibold text-xs sm:text-sm text-foreground break-all">
                    [{selectedReference.id}] {selectedReference.source}
                  </h3>
                  <Badge className="text-[11px]">第 {selectedReference.page} 页</Badge>
                  {selectedReference.parser && (
                    <Badge variant="secondary" className="text-[11px]">
                      {selectedReference.parser === 'mineru' ? 'MinerU v4' : 'PyMuPDF'}
                    </Badge>
                  )}
                  {typeof selectedReference.score === 'number' && selectedReference.score > 0 && (
                    <Badge variant="outline" className="text-[11px]">
                      相关度 {(selectedReference.score * 100).toFixed(0)}%
                    </Badge>
                  )}
                </div>

                <ScrollArea className="flex-1 mt-3">
                  <div className="text-xs sm:text-sm leading-relaxed whitespace-pre-wrap text-foreground bg-background/85 p-3.5 rounded-lg border border-border/70">
                    {selectedReference.text}
                  </div>
                </ScrollArea>
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground">
                选择一条引用查看原文片段
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
