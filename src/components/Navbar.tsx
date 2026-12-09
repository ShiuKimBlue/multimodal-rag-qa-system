import { Github, Layers, Menu, Moon, RefreshCw, Sun } from 'lucide-react';
import { APP_META, GITHUB_REPO_URL } from '../config/site';
import { HealthStatus } from '../types';
import { useTheme } from './theme-provider';
import { Button } from './ui/button';
import { cn } from './ui/utils';

interface NavbarProps {
  health: HealthStatus | null;
  healthLoading: boolean;
  healthError: boolean;
  onRetryHealth: () => void;
  onOpenMobileMenu: () => void;
  tourStatusStepActive?: boolean;
  onTourStatusAdvance?: () => void;
}

export function Navbar({
  health,
  healthLoading,
  healthError,
  onRetryHealth,
  onOpenMobileMenu,
  tourStatusStepActive = false,
  onTourStatusAdvance,
}: NavbarProps) {
  const { theme, setTheme } = useTheme();
  const isDark =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  const langchainLabel =
    health?.langchain_version && health.langchain_version !== 'unknown'
      ? `LangChain v${health.langchain_version}`
      : 'LangChain';

  const statusLabel = healthLoading
    ? '唤醒中'
    : healthError
      ? '离线(点击重连)'
      : health?.demo_llm_configured
        ? '演示在线'
        : '在线';

  const statusTone = healthLoading
    ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30'
    : healthError
      ? 'bg-red-500/12 text-red-700 dark:text-red-300 border-red-500/30 hover:bg-red-500/20 cursor-pointer'
      : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';

  const dotColor = healthLoading
    ? 'bg-amber-500 animate-pulse'
    : healthError
      ? 'bg-red-500'
      : 'bg-emerald-500';

  return (
    <header className="h-14 bg-background/80 backdrop-blur-xl border-b border-border/80 flex items-center justify-between px-3 sm:px-5 relative z-50 flex-shrink-0">
      <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenMobileMenu}
          aria-label="打开导航菜单"
          className="md:hidden w-9 h-9 flex-shrink-0 active:scale-95 transition-transform"
        >
          <Menu className="w-5 h-5" />
        </Button>

        <div className="hidden sm:flex w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white items-center justify-center shadow-sm flex-shrink-0">
          <Layers className="w-5 h-5" />
        </div>

        <div className="min-w-0">
          <h1 className="text-sm sm:text-base font-semibold tracking-tight text-foreground truncate">
            {APP_META.title}
          </h1>
          <p className="hidden sm:block text-[11px] text-muted-foreground truncate">
            {langchainLabel} · PyMuPDF / MinerU v4 · Qwen3-ASR
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
        <button
          type="button"
          data-tour="status"
          onClick={() => {
            if (tourStatusStepActive) {
              if (healthError && !healthLoading) onRetryHealth();
              onTourStatusAdvance?.();
              return;
            }
            if (healthError || !healthLoading) onRetryHealth();
          }}
          disabled={healthLoading && !tourStatusStepActive}
          title={
            health
              ? `存储: ${health.vector_backend} · LangChain v${health.langchain_version}（点击刷新）`
              : '后端小憩中，点我唤醒或刷新状态'
          }
          className={cn(
            'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-[11px] font-medium transition-all active:scale-95',
            statusTone
          )}
        >
          <span className={cn('w-1.5 h-1.5 rounded-full', dotColor)} />
          <span>{statusLabel}</span>
          {healthError && <RefreshCw className="w-3 h-3 ml-0.5" />}
        </button>

        <Button
          variant="outline"
          size="icon"
          asChild
          className="w-8 h-8 sm:w-auto sm:px-2.5 sm:gap-1.5 active:scale-95 transition-transform"
        >
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="访问我的开源仓库"
            title="访问我的开源仓库"
          >
            <Github className="w-4 h-4" />
            <span className="hidden sm:inline text-xs">GitHub</span>
          </a>
        </Button>

        <Button
          variant="outline"
          size="icon"
          onClick={() => setTheme(isDark ? 'light' : 'dark')}
          aria-label="切换深浅色主题"
          title={isDark ? '开灯' : '关灯'}
          className="w-8 h-8 relative active:scale-95 transition-transform"
        >
          <Sun className="h-4 w-4 rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
          <Moon className="absolute h-4 w-4 rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
        </Button>
      </div>
    </header>
  );
}
