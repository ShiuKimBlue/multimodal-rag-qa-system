import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertCircle, CheckCircle, Info, X, XCircle } from 'lucide-react';
import { ToastNoticeData } from '../types';
import { cn } from './ui/utils';

interface ToastNoticeProps {
  toast: ToastNoticeData | null;
  onClose: () => void;
}

const STYLE_MAP: Record<ToastNoticeData['type'], string> = {
  success: 'border-emerald-500/30 bg-emerald-50/95 dark:bg-emerald-950/90 text-emerald-950 dark:text-emerald-100',
  error: 'border-red-500/30 bg-red-50/95 dark:bg-red-950/90 text-red-950 dark:text-red-100',
  warning: 'border-amber-500/30 bg-amber-50/95 dark:bg-amber-950/90 text-amber-950 dark:text-amber-100',
  info: 'border-blue-500/30 bg-blue-50/95 dark:bg-blue-950/90 text-blue-950 dark:text-blue-100',
};

export function ToastNotice({ toast, onClose }: ToastNoticeProps) {
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => onCloseRef.current(), toast.duration ?? 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const renderIcon = (type: ToastNoticeData['type']) => {
    switch (type) {
      case 'success':
        return <CheckCircle className="w-5 h-5 text-emerald-500 flex-shrink-0" />;
      case 'error':
        return <XCircle className="w-5 h-5 text-red-500 flex-shrink-0" />;
      case 'warning':
        return <AlertCircle className="w-5 h-5 text-amber-500 flex-shrink-0" />;
      case 'info':
        return <Info className="w-5 h-5 text-blue-500 flex-shrink-0" />;
    }
  };

  return (
    <AnimatePresence>
      {toast && (
        <motion.div
          key={toast.id}
          initial={{ opacity: 0, y: -18, scale: 0.96 }}
          animate={{
            opacity: 1,
            y: 0,
            scale: 1,
            transition: { type: 'spring', bounce: 0, duration: 0.34 },
          }}
          exit={{
            opacity: 0,
            y: -14,
            scale: 0.96,
            transition: { duration: 0.16, ease: [0.4, 0, 1, 1] },
          }}
          className="fixed top-16 right-4 left-4 sm:left-auto sm:w-96 z-[100]"
        >
          <div
            className={cn(
              'p-3.5 rounded-xl border shadow-lg backdrop-blur-md flex items-start gap-3',
              STYLE_MAP[toast.type]
            )}
          >
            {renderIcon(toast.type)}
            <div className="flex-1 min-w-0">
              <h4 className="font-medium text-sm leading-snug">{toast.title}</h4>
              {toast.description && (
                <p className="text-xs opacity-80 mt-1 break-words leading-relaxed">
                  {toast.description}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭提示"
              className="opacity-60 hover:opacity-100 p-0.5 transition-opacity"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
