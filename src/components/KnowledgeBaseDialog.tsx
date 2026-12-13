import { useCallback, useEffect, useRef, useState } from 'react';
import { Database, FileText, FolderPlus, Loader2, Trash2, Upload } from 'lucide-react';
import { apiClient } from '../api/client';
import { DocumentInfo, KnowledgeBaseInfo, PdfParserMode } from '../types';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { ScrollArea } from './ui/scroll-area';
import { cn } from './ui/utils';

interface KnowledgeBaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  knowledgeBases: KnowledgeBaseInfo[];
  selectedKbId: string;
  onSelectKb: (kbId: string) => void;
  onRefreshKbs: () => Promise<void>;
  onUploadPdfToKb: (file: File, kbId: string, parserMode: PdfParserMode) => Promise<void>;
  defaultParserMode: PdfParserMode;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export function KnowledgeBaseDialog({
  open,
  onOpenChange,
  knowledgeBases,
  selectedKbId,
  onSelectKb,
  onRefreshKbs,
  onUploadPdfToKb,
  defaultParserMode,
  onNotify,
}: KnowledgeBaseDialogProps) {
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [newKbName, setNewKbName] = useState('');
  const [newKbDesc, setNewKbDesc] = useState('');
  const [creatingKb, setCreatingKb] = useState(false);
  const [parserMode, setParserMode] = useState<PdfParserMode>(defaultParserMode);
  const [uploading, setUploading] = useState(false);
  const [deletingKb, setDeletingKb] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const loadSeqRef = useRef(0);
  const selectedKbIdRef = useRef(selectedKbId);

  useEffect(() => {
    selectedKbIdRef.current = selectedKbId;
  }, [selectedKbId]);

  useEffect(() => {
    if (!open) {
      setConfirmDeleteOpen(false);
    }
  }, [open]);

  useEffect(() => {
    setParserMode(defaultParserMode);
  }, [defaultParserMode]);

  const activeKb = knowledgeBases.find((k) => k.id === selectedKbId);

  const loadDocs = useCallback(
    async (kbId: string) => {
      if (!kbId) return;
      const reqSeq = ++loadSeqRef.current;
      setLoadingDocs(true);
      try {
        const list = await apiClient.listDocuments(kbId);
        if (loadSeqRef.current === reqSeq) {
          setDocuments(list);
        }
      } catch (err) {
        if (loadSeqRef.current === reqSeq) {
          onNotify('error', '读取文档列表失败', err instanceof Error ? err.message : undefined);
        }
      } finally {
        if (loadSeqRef.current === reqSeq) {
          setLoadingDocs(false);
        }
      }
    },
    [onNotify]
  );

  useEffect(() => {
    if (open && selectedKbId) {
      void loadDocs(selectedKbId);
    }
  }, [open, selectedKbId, loadDocs]);

  const handleCreateKb = async () => {
    if (!newKbName.trim()) return;
    setCreatingKb(true);
    try {
      const created = await apiClient.createKnowledgeBase({
        name: newKbName.trim(),
        description: newKbDesc.trim(),
      });
      await onRefreshKbs();
      onSelectKb(created.id);
      setNewKbName('');
      setNewKbDesc('');
      onNotify('success', '知识库已创建', `已切换到「${created.name}」`);
    } catch (err) {
      onNotify('error', '创建知识库失败', err instanceof Error ? err.message : undefined);
    } finally {
      setCreatingKb(false);
    }
  };

  const handleDeleteKb = async () => {
    if (!activeKb || activeKb.is_demo || deletingKb) return;
    const deletedId = activeKb.id;
    const deletedName = activeKb.name;
    const fallbackKb = knowledgeBases.find((k) => k.id !== deletedId);
    setDeletingKb(true);
    try {
      await apiClient.deleteKnowledgeBase(deletedId);
      setConfirmDeleteOpen(false);
      if (selectedKbIdRef.current === deletedId && fallbackKb) {
        onSelectKb(fallbackKb.id);
      }
      await onRefreshKbs();
      onNotify('success', '知识库已删除', deletedName);
    } catch (err) {
      onNotify('error', '删除知识库失败', err instanceof Error ? err.message : undefined);
    } finally {
      setDeletingKb(false);
    }
  };

  const handleDeleteDoc = async (doc: DocumentInfo) => {
    const targetKbId = selectedKbId;
    try {
      await apiClient.deleteDocument(targetKbId, doc.doc_id);
      if (selectedKbIdRef.current === targetKbId) {
        await loadDocs(targetKbId);
      }
      await onRefreshKbs();
      onNotify('success', '文档已移除', doc.filename);
    } catch (err) {
      onNotify('error', '删除失败', err instanceof Error ? err.message : undefined);
    }
  };

  const handleFileChange = async (file: File) => {
    const targetKbId = selectedKbId;
    setUploading(true);
    try {
      await onUploadPdfToKb(file, targetKbId, parserMode);
      if (selectedKbIdRef.current === targetKbId) {
        await loadDocs(targetKbId);
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-2xl max-h-[88vh] flex flex-col p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Database className="w-5 h-5 text-blue-500" />
            <span>知识库与持久化文档管理</span>
          </DialogTitle>
          <DialogDescription>
            上传后的 PDF 会切分并持久化入库，支持多轮检索与页码溯源，无需重复上传。
          </DialogDescription>
        </DialogHeader>

        <div className="p-3 rounded-xl border border-border bg-muted/30 space-y-2">
          <div className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
            <FolderPlus className="w-3.5 h-3.5" />
            <span>新建业务知识库</span>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              value={newKbName}
              onChange={(e) => setNewKbName(e.target.value)}
              placeholder="知识库名称（如：华南区加装政策库）"
              className="h-9 text-base sm:text-sm"
            />
            <Input
              value={newKbDesc}
              onChange={(e) => setNewKbDesc(e.target.value)}
              placeholder="简短说明（可选）"
              className="h-9 text-base sm:text-sm"
            />
            <Button
              type="button"
              onClick={handleCreateKb}
              disabled={creatingKb || !newKbName.trim()}
              size="sm"
              className="h-9 flex-shrink-0"
            >
              {creatingKb ? <Loader2 className="w-4 h-4 animate-spin" /> : '创建'}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 py-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            {knowledgeBases.map((kb) => (
              <button
                key={kb.id}
                type="button"
                onClick={() => onSelectKb(kb.id)}
                className={cn(
                  'px-2.5 py-1 rounded-full text-xs border transition-colors',
                  kb.id === selectedKbId
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-card hover:bg-accent border-border text-foreground'
                )}
              >
                {kb.name} ({kb.doc_count})
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-md border border-border bg-muted/50 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setParserMode('pymupdf')}
                className={cn(
                  'px-2 py-0.5 rounded',
                  parserMode === 'pymupdf' && 'bg-background text-foreground shadow-sm font-medium'
                )}
              >
                PyMuPDF
              </button>
              <button
                type="button"
                onClick={() => setParserMode('mineru')}
                className={cn(
                  'px-2 py-0.5 rounded',
                  parserMode === 'mineru' && 'bg-background text-foreground shadow-sm font-medium'
                )}
              >
                MinerU v4
              </button>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="h-8 gap-1.5"
            >
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>上传 PDF</span>
            </Button>
            {activeKb && !activeKb.is_demo && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={deletingKb || uploading}
                onClick={() => setConfirmDeleteOpen(true)}
                className="h-8 text-destructive hover:text-destructive"
                title="删除当前自定义知识库"
              >
                {deletingKb ? '删除中...' : '删除库'}
              </Button>
            )}
          </div>
        </div>

        <ScrollArea className="flex-1 min-h-[200px] max-h-[340px] pr-2">
          {loadingDocs ? (
            <div className="py-12 flex items-center justify-center text-sm text-muted-foreground gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>正在加载文档列表...</span>
            </div>
          ) : documents.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              当前知识库暂无文档，点击上方「上传 PDF」即可切分入库。
            </div>
          ) : (
            <div className="space-y-2">
              {documents.map((doc) => (
                <div
                  key={doc.doc_id}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border bg-card"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <FileText className="w-4 h-4 text-orange-500 mt-0.5 flex-shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-medium truncate">{doc.filename}</div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-muted-foreground">
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                          {doc.parser_mode === 'mineru' ? 'MinerU v4' : 'PyMuPDF'}
                        </Badge>
                        <span>{doc.page_count} 页</span>
                        <span>·</span>
                        <span>{doc.chunk_count} 个切片</span>
                      </div>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => handleDeleteDoc(doc)}
                    aria-label="删除文档"
                    className="w-8 h-8 text-muted-foreground hover:text-destructive flex-shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

        <input
          ref={fileRef}
          type="file"
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void handleFileChange(f);
          }}
        />
      </DialogContent>
    </Dialog>

    <AlertDialog
      open={confirmDeleteOpen}
      onOpenChange={(next) => {
        if (!deletingKb) setConfirmDeleteOpen(next);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认删除自定义知识库？</AlertDialogTitle>
          <AlertDialogDescription>
            即将永久删除知识库「{activeKb?.name}」及其全部已入库文档与索引切片，此操作无法撤销。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deletingKb}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={deletingKb}
            onClick={(e) => {
              e.preventDefault();
              void handleDeleteKb();
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {deletingKb ? '正在删除...' : '确认删除'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
  );
}
