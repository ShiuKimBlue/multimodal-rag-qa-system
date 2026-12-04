import { cn } from './ui/utils';

interface CitationBadgeProps {
  number: number;
  active: boolean;
  onClick: () => void;
}

export function CitationBadge({ number, active, onClick }: CitationBadgeProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!active}
      title={active ? `查看参考来源 [${number}]` : `未匹配到引用片段 [${number}]`}
      className={cn(
        'inline-flex items-center justify-center align-super min-w-[1.25rem] h-5 px-1 mx-0.5 text-[11px] font-semibold rounded-full transition-transform duration-150',
        active
          ? 'bg-blue-600 text-white hover:bg-blue-700 hover:scale-105 active:scale-95 cursor-pointer shadow-sm'
          : 'bg-muted text-muted-foreground opacity-60 cursor-not-allowed'
      )}
    >
      {number}
    </button>
  );
}
