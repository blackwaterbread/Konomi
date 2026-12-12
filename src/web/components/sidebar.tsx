import {
  Folder,
  Clock,
  Plus,
  FolderPlus,
  GripVertical,
  Trash2,
  Loader2,
  Eye,
  EyeClosed,
  ExternalLink,
  Star,
  Tag,
  Shuffle,
  RefreshCw,
  ChevronRight,
  ChevronDown,
  X,
  Search,
  RotateCcw,
} from "lucide-react";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { toast } from "sonner";
import {
  useDuplicateResolutionDialog,
  type PendingFolder,
} from "@/hooks/useDuplicateResolutionDialog";
import { Button } from "@/components/ui/button";
import { DuplicateResolutionDialog } from "@/components/duplicate-resolution-dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuItemPrimitive,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import infoImageUrl from "@/assets/images/info.webp";
import type { Category, Folder as FolderRecord } from "@preload/index.d";
import {
  normalizeSubfolderPath,
  subfolderKey,
  type Subfolder,
} from "@/hooks/useSubfolderState";
import { useTranslation } from "react-i18next";
import { AvailableFoldersDialog } from "@/components/available-folders-dialog";
import { useApi } from "@/api";
import { useLongPress } from "@/lib/long-press";
import { useIsMobile } from "@/hooks/useBreakpoint";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

interface SidebarViewState {
  activeView: string;
  onViewChange: (view: string) => void;
}

interface SidebarFolderState {
  folders: FolderRecord[];
  selectedFolderIds?: Set<number>;
  collapsedFolderIds?: Set<number>;
  rollbackRequest?: { id: number; folderIds: number[] } | null;
  scanningFolderIds?: Set<number>;
  /** Keyed by `subfolderKey`; populated during subfolder-scoped scans. */
  scanningSubPaths?: Set<string>;
  scanning?: boolean;
  subfoldersByFolder?: Map<number, Subfolder[]>;
  collapsedSubfolderPaths?: Set<string>;
  isSubfolderVisible?: (path: string, folderId: number) => boolean;
  isRootVisible?: (folderId: number) => boolean;
  isFolderPartial?: (folderId: number) => boolean;
  isFolderVisibilityDefault?: boolean;
}

interface SidebarFolderActions {
  createFolder: (name: string, path: string) => Promise<FolderRecord>;
  addFolders: (paths: string[]) => Promise<{
    added: FolderRecord[];
    errors: { path: string; message: string }[];
  }>;
  deleteFolder: (id: number) => Promise<void>;
  renameFolder: (id: number, name: string) => Promise<void>;
  reorderFolders: (ids: number[]) => void;
  onFolderToggle?: (id: number) => void;
  onFolderIsolate?: (id: number) => void;
  onSubfolderIsolate?: (folderId: number, subfolderPath: string) => void;
  onResetVisibility?: () => void;
  onFolderToggleCollapse?: (id: number) => void;
  onFolderRemoved?: (id: number) => void;
  onFolderAdded?: (folderId: number) => void;
  onFoldersAdded?: (folderIds: number[]) => void;
  onFolderCancelled?: (id: number) => void;
  onFolderRescan?: (id: number) => void;
  onSubfolderRescan?: (folderId: number, subfolderPath: string) => void;
  onRescanAll?: () => void;
  onSubfolderToggle?: (path: string, folderId: number) => void;
  onSubfolderToggleCollapse?: (path: string) => void;
  onRootToggle?: (folderId: number) => void;
  seedSubfolders?: (
    folderId: number,
    subdirs: { name: string; path: string }[],
  ) => void;
}

interface SidebarCategoryState {
  categories: Category[];
  selectedCategoryId: number | null;
}

interface SidebarCategoryActions {
  onCategorySelect: (id: number | null) => void;
  onCategoryCreate: (name: string) => void;
  onCategoryRename: (id: number, name: string) => void;
  onCategoryDelete: (id: number) => void;
  onCategoryReorder: (ids: number[]) => void;
  onCategoryAddByPrompt: (id: number, query: string) => void;
  onCategorySetColor: (id: number, color: string | null) => void;
  onRandomRefresh: () => void;
}

interface SidebarProps {
  view: SidebarViewState;
  folderState: SidebarFolderState;
  folderActions: SidebarFolderActions;
  categoryState: SidebarCategoryState;
  categoryActions: SidebarCategoryActions;
  isAnalyzing?: boolean;
  onCheckingDuplicatesChange?: (checking: boolean) => void;
  onClose?: () => void;
}

export interface SidebarHandle {
  openFolderDialog: () => void;
}

const views = [
  { id: "all", icon: Folder },
  { id: "recent", icon: Clock },
] as const;

interface ElectronFolderAddDialogProps {
  openRequest: number;
  onSubmit: (name: string, path: string) => Promise<void>;
}

const ElectronFolderAddDialog = memo(function ElectronFolderAddDialog({
  openRequest,
  onSubmit,
}: ElectronFolderAddDialogProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const lastOpenRequestRef = useRef(0);

  useEffect(() => {
    if (openRequest === 0 || openRequest === lastOpenRequestRef.current) return;
    lastOpenRequestRef.current = openRequest;
    setOpen(true);
  }, [openRequest]);

  const handleBrowse = useCallback(async () => {
    if (submittingRef.current) return;
    try {
      const selected = await window.dialog.selectDirectory();
      if (selected) {
        setPath(selected);
        if (!name.trim()) {
          const derived =
            selected.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ||
            selected;
          setName(derived);
        }
      }
    } catch {
      // dialog cancelled
    }
  }, [name]);

  const handleSubmit = useCallback(() => {
    if (submittingRef.current) return;
    const trimmedName = name.trim();
    const trimmedPath = path.trim();
    if (!trimmedName || !trimmedPath) return;
    submittingRef.current = true;
    setSubmitting(true);
    setOpen(false);
    setName("");
    setPath("");
    onSubmit(trimmedName, trimmedPath).finally(() => {
      submittingRef.current = false;
      setSubmitting(false);
    });
  }, [name, path, onSubmit]);

  const handleOpenChange = useCallback((next: boolean) => {
    if (!next && submittingRef.current) return;
    if (!next) {
      setName("");
      setPath("");
    }
    setOpen(next);
  }, []);

  const canSubmit = !!name.trim() && !!path.trim() && !submitting;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("sidebar.dialog.newFolderTitle")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm text-muted-foreground">
              {t("sidebar.dialog.name")}
            </label>
            <Input
              placeholder={t("sidebar.dialog.namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm text-muted-foreground">
              {t("sidebar.dialog.path")}
            </label>
            <div className="flex gap-2">
              <Input
                placeholder={t("sidebar.dialog.pathPlaceholder")}
                value={path}
                className="flex-1 font-mono text-xs"
                readOnly
              />
              <Button variant="outline" onClick={handleBrowse}>
                {t("sidebar.dialog.browse")}
              </Button>
            </div>
          </div>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("common.cancel")}</Button>
          </DialogClose>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {t("sidebar.dialog.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

interface MultiFolderEntry {
  path: string;
  name: string;
}

function pathToFolderName(folderPath: string): string {
  return (
    folderPath.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ||
    folderPath
  );
}

interface SidebarMultiFolderDialogProps {
  openRequest: number;
  onSubmit: (paths: string[]) => void;
}

const SidebarMultiFolderDialog = memo(function SidebarMultiFolderDialog({
  openRequest,
  onSubmit,
}: SidebarMultiFolderDialogProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<MultiFolderEntry[]>([]);
  const lastOpenRequestRef = useRef(0);

  useEffect(() => {
    if (openRequest === 0 || openRequest === lastOpenRequestRef.current) return;
    lastOpenRequestRef.current = openRequest;
    setEntries([]);
    setOpen(true);
  }, [openRequest]);

  const handleOpenChange = useCallback((next: boolean) => {
    if (!next) setEntries([]);
    setOpen(next);
  }, []);

  const handleBrowse = useCallback(async () => {
    try {
      const paths = await window.dialog.selectDirectories();
      if (!paths || paths.length === 0) return;
      setEntries((prev) => {
        const existing = new Set(prev.map((e) => e.path));
        const newEntries = paths
          .filter((p) => !existing.has(p))
          .map((p) => ({ path: p, name: pathToFolderName(p) }));
        return [...prev, ...newEntries];
      });
    } catch {
      // dialog cancelled
    }
  }, []);

  const handleRemove = useCallback((path: string) => {
    setEntries((prev) => prev.filter((e) => e.path !== path));
  }, []);

  const handleSubmit = useCallback(() => {
    if (entries.length === 0) return;
    const paths = entries.map((e) => e.path);
    setEntries([]);
    setOpen(false);
    void onSubmit(paths);
  }, [entries, onSubmit]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("sidebar.dialog.multiFolderTitle")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {entries.length > 0 ? (
            <div className="space-y-1.5 max-h-56 overflow-y-auto">
              {entries.map((entry) => (
                <div
                  key={entry.path}
                  className="flex items-center gap-2 rounded-md border px-3 py-2"
                >
                  <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{entry.name}</p>
                    <p className="text-xs text-muted-foreground font-mono truncate">
                      {entry.path}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 shrink-0"
                    onClick={() => handleRemove(entry.path)}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground">
              <FolderPlus className="h-8 w-8 mb-2 opacity-50" />
              <p className="text-sm">{t("sidebar.dialog.multiFolderEmpty")}</p>
            </div>
          )}
          <Button
            variant="outline"
            className="w-full"
            onClick={handleBrowse}
          >
            <FolderPlus className="h-4 w-4 mr-2" />
            {t("sidebar.dialog.multiFolderBrowse")}
          </Button>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("common.cancel")}</Button>
          </DialogClose>
          <Button onClick={handleSubmit} disabled={entries.length === 0}>
            {t("sidebar.dialog.addCount", { count: entries.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

interface SidebarNewCategoryDialogProps {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string) => void;
}

const SidebarNewCategoryDialog = memo(function SidebarNewCategoryDialog({
  open,
  onClose,
  onCreate,
}: SidebarNewCategoryDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState("");

  const handleCreate = useCallback(() => {
    const trimmedName = name.trim();
    if (!trimmedName) return;
    setName("");
    onCreate(trimmedName);
  }, [name, onCreate]);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setName("");
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("sidebar.dialog.newCategoryTitle")}</DialogTitle>
        </DialogHeader>
        <Input
          placeholder={t("sidebar.dialog.newCategoryPlaceholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter") handleCreate();
          }}
        />
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("common.cancel")}</Button>
          </DialogClose>
          <Button onClick={handleCreate} disabled={!name.trim()}>
            {t("sidebar.dialog.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

interface SidebarAddByPromptDialogProps {
  categoryId: number | null;
  onClose: () => void;
  onSubmit: (categoryId: number, query: string) => void;
}

const SidebarAddByPromptDialog = memo(function SidebarAddByPromptDialog({
  categoryId,
  onClose,
  onSubmit,
}: SidebarAddByPromptDialogProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const open = categoryId !== null;

  const handleSubmit = useCallback(() => {
    if (categoryId === null) return;
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return;
    setQuery("");
    onSubmit(categoryId, trimmedQuery);
  }, [categoryId, onSubmit, query]);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setQuery("");
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("sidebar.dialog.addByPromptTitle")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-1.5">
          <p className="text-sm text-muted-foreground">
            {t("sidebar.dialog.addByPromptDescription")}
          </p>
          <Input
            placeholder={t("sidebar.dialog.addByPromptPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSubmit();
            }}
          />
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("common.cancel")}</Button>
          </DialogClose>
          <Button onClick={handleSubmit} disabled={!query.trim()}>
            {t("sidebar.dialog.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

interface SidebarFolderRowProps {
  folder: FolderRecord;
  isScanning: boolean;
  isSelected: boolean;
  isPartial?: boolean;
  dragTargetPosition: "before" | "after" | null;
  isDragging: boolean;
  scanning?: boolean;
  isAnalyzing?: boolean;
  depth?: number;
  hasChildren?: boolean;
  isCollapsed?: boolean;
  onRename: (id: number, name: string) => Promise<void>;
  onToggle?: (id: number) => void;
  onIsolate?: (id: number) => void;
  onToggleCollapse?: (id: number) => void;
  onDeleteRequest: (target: { id: number; name: string }) => void;
  onReveal: (folderId: number) => void;
  onRescan: (folder: FolderRecord) => void;
  onDragStart?: (id: number) => void;
  onDragOver?: (id: number, position: "before" | "after") => void;
  onDrop?: (id: number, position: "before" | "after") => void;
  onDragEnd?: () => void;
  isRootVisible?: boolean;
  onRootToggle?: (id: number) => void;
}

const SidebarFolderRow = memo(function SidebarFolderRow({
  folder,
  isScanning,
  isSelected,
  isPartial = false,
  dragTargetPosition,
  isDragging,
  scanning,
  isAnalyzing,
  depth = 0,
  hasChildren = false,
  isCollapsed = false,
  onRename,
  onToggle,
  onIsolate,
  onToggleCollapse,
  onDeleteRequest,
  onReveal,
  onRescan,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  isRootVisible,
  onRootToggle,
}: SidebarFolderRowProps) {
  const { t } = useTranslation();
  const { appInfo } = useApi();
  const isElectron = appInfo.isElectron;
  const isMobile = useIsMobile();
  const { handlers: longPressHandlers } = useLongPress(() => {}, {
    haptic: true,
    ms: 450,
    touchOnly: true,
  });
  /*
  간편하게 폴더/카테고리 Sidebar에서 Input 입력으로 이름 바꿀 수 있는 기능이었는데 이런저런 이유로 비활성화
  그리고 이거 요상한 버그가 있는데 카테고리 Input에 이름 바꾸면 위에 Folder까지 리렌더링 되는데, 
  폴더 Input에 먼저 입력이 들어가고 난 뒤에 카테고리 Input 변경하면 또 리렌더링이 의도한대로 작동한다. 
  고치다가 걍 버릴거라 냅둠
  
  const inputRef = useRef<HTMLInputElement>(null);
  const skipCommitRef = useRef(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingName, setEditingName] = useState(folder.name);
  useEffect(() => {
    if (!isEditing) {
      setEditingName(folder.name);
    }
  }, [folder.name, isEditing]);

  const handleStartEditing = useCallback(() => {
    if (isScanning) return;
    setEditingName(folder.name);
    setIsEditing(true);
  }, [folder.name, isScanning]);

  const handleCancelEditing = useCallback(() => {
    skipCommitRef.current = true;
    setEditingName(folder.name);
    setIsEditing(false);
  }, [folder.name]);

  const handleCommitEditing = useCallback(async () => {
    const trimmedName = editingName.trim();

    if (trimmedName && trimmedName !== folder.name) {
      try {
        await onRename(folder.id, trimmedName);
      } catch (e: unknown) {
        toast.error(
          t("sidebar.errors.folderRenameFailed", {
            message: e instanceof Error ? e.message : String(e),
          }),
        );
        setEditingName(folder.name);
      }
    } else {
      setEditingName(folder.name);
    }

    setIsEditing(false);
  }, [editingName, folder.id, folder.name, onRename, t]);
  */

  const inputRef = useRef<HTMLInputElement>(null);
  const skipCommitRef = useRef(false);
  // Set by the context menu's rename item. The menu traps focus while open and
  // hands it back to its trigger as it closes, so the input's autoFocus never
  // sticks; onCloseAutoFocus gives it to the input instead.
  const focusInputOnMenuCloseRef = useRef(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const isEditing = editingName !== null;
  const currentEditingName = editingName ?? folder.name;
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [folderStats, setFolderStats] = useState<{
    path: string;
    imageCount: number;
    createdAt: Date;
  } | null>(null);
  const [folderSize, setFolderSize] = useState<number | null>(null);

  useEffect(() => {
    if (!propertiesOpen) return;
    setFolderStats(null);
    setFolderSize(null);
    window.folder.stats(folder.id).then((stats) => {
      if (stats) setFolderStats(stats);
    });
    window.folder.size(folder.id).then(setFolderSize);
  }, [propertiesOpen, folder.id]);

  const handleStartEditing = useCallback(() => {
    if (isScanning) return;
    setEditingName(folder.name);
  }, [folder.name, isScanning]);

  const handleCancelEditing = useCallback(() => {
    skipCommitRef.current = true;
    setEditingName(null);
  }, []);

  const handleCommitEditing = useCallback(async () => {
    const trimmedName = currentEditingName.trim();

    if (trimmedName && trimmedName !== folder.name) {
      try {
        await onRename(folder.id, trimmedName);
      } catch (e: unknown) {
        toast.error(
          t("sidebar.errors.folderRenameFailed", {
            message: e instanceof Error ? e.message : String(e),
          }),
        );
      }
    }

    setEditingName(null);
  }, [currentEditingName, folder.id, folder.name, onRename, t]);

  const depthPadding = [
    "px-2",
    "pl-5 pr-2",
    "pl-8 pr-2",
    "pl-11 pr-2",
  ] as const;
  const paddingClass = depthPadding[Math.min(depth, 3)];
  // depth >= 2에서는 eye 아이콘도 hover에서만 표시 (공간 절약)
  const eyeHoverOnly = depth >= 2;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          draggable={!isMobile && !isEditing && depth === 0}
          onDragStart={(e) => {
            if (isMobile || isEditing || depth !== 0) return;
            onDragStart?.(folder.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={(e) => {
            if (isMobile || isEditing || depth !== 0) return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            const pos =
              e.clientY < rect.top + rect.height / 2 ? "before" : "after";
            onDragOver?.(folder.id, pos);
          }}
          onDrop={(e) => {
            if (isMobile || depth !== 0) return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            const pos =
              e.clientY < rect.top + rect.height / 2 ? "before" : "after";
            onDrop?.(folder.id, pos);
          }}
          onDragEnd={() => onDragEnd?.()}
          {...longPressHandlers}
          className={cn(
            "group relative flex items-center gap-2 py-2 sm:py-1.5 rounded-md cursor-pointer hover:bg-sidebar-accent",
            paddingClass,
            dragTargetPosition === "before" &&
              "before:absolute before:left-2 before:right-2 before:top-0 before:h-0.5 before:bg-primary before:rounded-full",
            dragTargetPosition === "after" &&
              "after:absolute after:left-2 after:right-2 after:bottom-0 after:h-0.5 after:bg-primary after:rounded-full",
            isDragging && "opacity-60",
          )}
        >
          {/* 왼쪽 아이콘: 자식 있으면 chevron, root이면 grip, 그 외 spacer */}
          {hasChildren ? (
            <button
              className="h-7 w-7 sm:h-3.5 sm:w-3.5 shrink-0 flex items-center justify-center text-muted-foreground/70 hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse?.(folder.id);
              }}
            >
              {isCollapsed ? (
                <ChevronRight className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              ) : (
                <ChevronDown className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              )}
            </button>
          ) : depth === 0 && !isMobile ? (
            <GripVertical className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0 cursor-grab active:cursor-grabbing" />
          ) : (
            <span className="h-3.5 w-3.5 shrink-0" />
          )}
          <Folder className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          {isEditing ? (
            <Input
              ref={inputRef}
              className="flex-1 min-w-0 h-auto rounded-none border-0 border-b border-primary bg-transparent dark:bg-transparent px-0 py-0 text-sm text-foreground shadow-none focus-visible:border-primary focus-visible:ring-0"
              value={currentEditingName}
              autoFocus
              onChange={(e) => setEditingName(e.target.value)}
              onBlur={() => {
                if (skipCommitRef.current) {
                  skipCommitRef.current = false;
                  return;
                }
                void handleCommitEditing();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") inputRef.current?.blur();
                if (e.key === "Escape") {
                  handleCancelEditing();
                }
              }}
            />
          ) : (
            <span className="flex-1 min-w-0 text-sm text-foreground truncate cursor-pointer">
              {folder.name}
            </span>
          )}
          {isEditing ? null : isScanning ? (
            <Loader2 className="h-3.5 w-3.5 text-muted-foreground animate-spin shrink-0" />
          ) : (
            <>
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "h-9 w-9 sm:h-5 sm:w-5",
                  eyeHoverOnly &&
                    "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover-none:opacity-100",
                  isPartial || isSelected
                    ? "text-primary"
                    : "text-muted-foreground hover:text-primary",
                )}
                onClick={() => onToggle?.(folder.id)}
                title={t("sidebar.folders.toggleAll")}
              >
                {isPartial ? (
                  <EyeClosed className="h-4 w-4 sm:h-3 sm:w-3" />
                ) : (
                  <Eye className="h-4 w-4 sm:h-3 sm:w-3" />
                )}
              </Button>
              {hasChildren && (
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "h-9 w-9 sm:h-5 sm:w-5",
                    isRootVisible !== false
                      ? "text-primary"
                      : "text-muted-foreground hover:text-primary",
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRootToggle?.(folder.id);
                  }}
                  title={t("sidebar.folders.toggleRoot")}
                >
                  <Folder className="h-3.5 w-3.5 sm:h-2.5 sm:w-2.5" />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 sm:h-5 sm:w-5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover-none:opacity-100 text-muted-foreground hover:text-primary"
                onClick={(e) => {
                  e.stopPropagation();
                  onRescan(folder);
                }}
                disabled={scanning || isAnalyzing}
                title={t("sidebar.folders.rescan")}
                aria-label={t("sidebar.folders.rescan")}
              >
                <RefreshCw className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
              </Button>
              {isElectron && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 sm:h-5 sm:w-5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover-none:opacity-100 text-muted-foreground hover:text-destructive"
                  onClick={() =>
                    onDeleteRequest({
                      id: folder.id,
                      name: folder.name,
                    })
                  }
                  disabled={scanning}
                >
                  <span className="relative inline-flex items-center justify-center">
                    <Trash2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                    {scanning && (
                      <span className="absolute inset-0 flex items-center justify-center -translate-x-[0.75px] translate-y-[0.75px]">
                        <span className="block h-[140%] w-px bg-current rotate-45" />
                      </span>
                    )}
                  </span>
                </Button>
              )}
            </>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-48"
        onCloseAutoFocus={(e) => {
          if (!focusInputOnMenuCloseRef.current) return;
          focusInputOnMenuCloseRef.current = false;
          e.preventDefault();
          inputRef.current?.focus();
        }}
      >
        {isElectron && (
          <>
            <ContextMenuItem
              onSelect={() => {
                onReveal(folder.id);
              }}
            >
              <ExternalLink className="h-4 w-4" />
              {t("sidebar.folders.openInExplorer")}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem
          disabled={scanning || isAnalyzing}
          onSelect={() => {
            onRescan(folder);
          }}
        >
          <RefreshCw className="h-4 w-4" />
          {t("sidebar.folders.rescan")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={scanning || isAnalyzing}
          onSelect={() => onIsolate?.(folder.id)}
        >
          {t("sidebar.folders.isolate")}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={isScanning}
          onSelect={() => {
            focusInputOnMenuCloseRef.current = true;
            handleStartEditing();
          }}
        >
          {t("sidebar.folders.rename")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => setPropertiesOpen(true)}>
          {t("sidebar.folders.properties")}
        </ContextMenuItem>
        {/* Also on the web server, where folders follow the volumes under
            KONOMI_DATA_ROOT: it removes a folder whose volume is gone and
            refuses (409) one whose directory is still mounted. */}
        <ContextMenuSeparator />
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          disabled={scanning}
          onSelect={() =>
            onDeleteRequest({
              id: folder.id,
              name: folder.name,
            })
          }
        >
          {t("sidebar.folders.delete")}
        </ContextMenuItem>
      </ContextMenuContent>
      <Dialog open={propertiesOpen} onOpenChange={setPropertiesOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("sidebar.folderProperties.title")}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm">
            <span className="text-muted-foreground">
              {t("sidebar.folderProperties.path")}
            </span>
            <span className="truncate select-text" title={folder.path}>
              {folder.path}
            </span>
            <span className="text-muted-foreground">
              {t("sidebar.folderProperties.imageCount")}
            </span>
            <span>
              {folderStats ? (
                t("sidebar.folderProperties.imageCountValue", {
                  count: folderStats.imageCount,
                })
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              )}
            </span>
            <span className="text-muted-foreground">
              {t("sidebar.folderProperties.folderSize")}
            </span>
            <span>
              {folderSize !== null ? (
                formatBytes(folderSize)
              ) : (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              )}
            </span>
            <span className="text-muted-foreground">
              {t("sidebar.folderProperties.createdAt")}
            </span>
            <span>{new Date(folder.createdAt).toLocaleDateString()}</span>
          </div>
        </DialogContent>
      </Dialog>
    </ContextMenu>
  );
});

const SUBFOLDER_DEPTH_PADDING = ["pl-5 pr-2", "pl-8 pr-2", "pl-11 pr-2"] as const;

interface SidebarSubfolderRowProps {
  subfolder: Subfolder;
  isVisible: boolean;
  hasChildren?: boolean;
  isCollapsed?: boolean;
  isolateDisabled?: boolean;
  isScanning?: boolean;
  rescanDisabled?: boolean;
  onToggle?: (path: string, folderId: number) => void;
  onToggleCollapse?: (path: string) => void;
  onIsolate?: (folderId: number, subfolderPath: string) => void;
  onRescan?: (folderId: number, subfolderPath: string) => void;
}

const SidebarSubfolderRow = memo(function SidebarSubfolderRow({
  subfolder,
  isVisible,
  hasChildren = false,
  isCollapsed = false,
  isolateDisabled,
  isScanning = false,
  rescanDisabled,
  onToggle,
  onToggleCollapse,
  onIsolate,
  onRescan,
}: SidebarSubfolderRowProps) {
  const { t } = useTranslation();
  const { appInfo } = useApi();
  const isElectron = appInfo.isElectron;
  const { handlers: longPressHandlers } = useLongPress(() => {}, {
    haptic: true,
    ms: 450,
    touchOnly: true,
  });
  const paddingClass = SUBFOLDER_DEPTH_PADDING[Math.min(subfolder.depth - 1, 2)];
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group flex items-center gap-2 py-1.5 sm:py-0.5 rounded-md cursor-pointer hover:bg-sidebar-accent",
            paddingClass,
            isVisible
              ? "text-muted-foreground hover:text-foreground"
              : "text-muted-foreground/40 hover:text-muted-foreground",
          )}
          onClick={() => onToggle?.(subfolder.path, subfolder.folderId)}
          {...longPressHandlers}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-label={
                isCollapsed
                  ? t("sidebar.folders.expand")
                  : t("sidebar.folders.collapse")
              }
              aria-expanded={!isCollapsed}
              className="h-7 w-7 sm:h-3.5 sm:w-3.5 shrink-0 flex items-center justify-center text-muted-foreground/70 hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse?.(subfolder.path);
              }}
            >
              {isCollapsed ? (
                <ChevronRight className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              ) : (
                <ChevronDown className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              )}
            </button>
          ) : (
            <span className="h-3.5 w-3.5 shrink-0" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 min-w-0 text-sm truncate">
            {subfolder.name}
          </span>
          {isScanning ? (
            <Loader2 className="h-3.5 w-3.5 text-muted-foreground animate-spin shrink-0" />
          ) : (
            <>
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  "h-9 w-9 sm:h-5 sm:w-5",
                  isVisible
                    ? "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover-none:opacity-100 text-primary"
                    : "text-muted-foreground/40 hover:text-primary",
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle?.(subfolder.path, subfolder.folderId);
                }}
              >
                <Eye className="h-4 w-4 sm:h-3 sm:w-3" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 sm:h-5 sm:w-5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover-none:opacity-100 text-muted-foreground hover:text-primary"
                disabled={rescanDisabled}
                onClick={(e) => {
                  e.stopPropagation();
                  onRescan?.(subfolder.folderId, subfolder.path);
                }}
                title={t("sidebar.folders.rescanSubfolder")}
                aria-label={t("sidebar.folders.rescanSubfolder")}
              >
                <RefreshCw className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
              </Button>
            </>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          disabled={rescanDisabled}
          onSelect={() => onRescan?.(subfolder.folderId, subfolder.path)}
        >
          <RefreshCw className="h-4 w-4" />
          {t("sidebar.folders.rescanSubfolder")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={isolateDisabled}
          onSelect={() => onIsolate?.(subfolder.folderId, subfolder.path)}
        >
          {t("sidebar.folders.isolate")}
        </ContextMenuItem>
        {isElectron && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={() => window.folder.revealInExplorer(subfolder.path)}
            >
              <ExternalLink className="h-4 w-4 mr-2" />
              {t("sidebar.folders.openInExplorer")}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
});

const CATEGORY_COLORS: { value: string; label: string }[] = [
  { value: "#ef4444", label: "Red" },
  { value: "#f97316", label: "Orange" },
  { value: "#eab308", label: "Yellow" },
  { value: "#22c55e", label: "Green" },
  { value: "#14b8a6", label: "Teal" },
  { value: "#3b82f6", label: "Blue" },
  { value: "#8b5cf6", label: "Purple" },
  { value: "#ec4899", label: "Pink" },
];

interface SidebarCategoryRowProps {
  category: Category;
  isSelected: boolean;
  isDragTarget: boolean;
  isDragging: boolean;
  onSelect: (id: number | null) => void;
  onRename: (id: number, name: string) => void;
  onDelete: (id: number) => void;
  onAddByPrompt: (id: number) => void;
  onSetColor: (id: number, color: string | null) => void;
  onRandomRefresh: () => void;
  onDragStart: (id: number) => void;
  onDragOver: (id: number) => void;
  onDrop: (id: number) => void;
  onDragEnd: () => void;
}

const SidebarCategoryRow = memo(function SidebarCategoryRow({
  category,
  isSelected,
  isDragTarget,
  isDragging,
  onSelect,
  onRename,
  onDelete,
  onAddByPrompt,
  onSetColor,
  onRandomRefresh,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: SidebarCategoryRowProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const isDraggable = !category.isBuiltin && !isMobile;
  const { handlers: longPressHandlers } = useLongPress(() => {}, {
    haptic: true,
    ms: 450,
    touchOnly: true,
  });

  // Category inline rename notes:
  // Add your comments here.
  /*
  const inputRef = useRef<HTMLInputElement>(null);
  const skipCommitRef = useRef(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingName, setEditingName] = useState(category.name);
  const isDraggable = !category.isBuiltin && !isEditing;

  useEffect(() => {
    if (!isEditing) {
      setEditingName(category.name);
    }
  }, [category.name, isEditing]);

  const handleStartEditing = useCallback(() => {
    if (category.isBuiltin) return;
    setEditingName(category.name);
    setIsEditing(true);
  }, [category.isBuiltin, category.name]);

  const handleCancelEditing = useCallback(() => {
    skipCommitRef.current = true;
    setEditingName(category.name);
    setIsEditing(false);
  }, [category.name]);

  const handleCommitEditing = useCallback(() => {
    const trimmedName = editingName.trim();
    if (trimmedName && trimmedName !== category.name) {
      onRename(category.id, trimmedName);
    } else {
      setEditingName(category.name);
    }
    setIsEditing(false);
  }, [category.id, category.name, editingName, onRename]);
  */

  const inputRef = useRef<HTMLInputElement>(null);
  const skipCommitRef = useRef(false);
  // Same as the folder row: the rename item's input gets focus from
  // onCloseAutoFocus, since the closing menu would hand it to its trigger.
  const focusInputOnMenuCloseRef = useRef(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const isEditing = editingName !== null;
  const currentEditingName = editingName ?? category.name;
  const isContextRenameEnabled = !category.isBuiltin;
  const isInteractiveDraggable = !category.isBuiltin && !isEditing && !isMobile;

  const handleStartEditing = useCallback(() => {
    if (!isContextRenameEnabled) return;
    setEditingName(category.name);
  }, [category.name, isContextRenameEnabled]);

  const handleCancelEditing = useCallback(() => {
    skipCommitRef.current = true;
    setEditingName(null);
  }, []);

  const handleCommitEditing = useCallback(() => {
    const trimmedName = currentEditingName.trim();
    if (trimmedName && trimmedName !== category.name) {
      onRename(category.id, trimmedName);
    }
    setEditingName(null);
  }, [category.id, category.name, currentEditingName, onRename]);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          draggable={isInteractiveDraggable}
          onDragStart={(e) => {
            if (!isInteractiveDraggable) return;
            onDragStart(category.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={(e) => {
            if (!isInteractiveDraggable) return;
            e.preventDefault();
            onDragOver(category.id);
          }}
          onDrop={(e) => {
            e.preventDefault();
            onDrop(category.id);
          }}
          onDragEnd={onDragEnd}
          {...longPressHandlers}
          className={cn(
            "group flex items-center gap-2 px-2 py-2 sm:py-1.5 rounded-md transition-colors",
            "cursor-pointer",
            isDraggable && "cursor-grab active:cursor-grabbing",
            isDragTarget && "ring-1 ring-primary/40",
            isDragging && "opacity-60",
            isSelected
              ? "bg-sidebar-accent text-foreground"
              : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
          )}
          onClick={() => {
            if (!isEditing) {
              onSelect(isSelected ? null : category.id);
            }
          }}
        >
          {category.isBuiltin || isMobile ? (
            <span className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <GripVertical className="h-3.5 w-3.5 text-muted-foreground/60 shrink-0" />
          )}
          {category.isBuiltin && category.order === 1 ? (
            <Shuffle className="h-3.5 w-3.5 shrink-0" />
          ) : category.isBuiltin ? (
            <Star
              className={cn(
                "h-3.5 w-3.5 shrink-0",
                isSelected && "fill-current",
              )}
            />
          ) : (
            <Tag
              className="h-3.5 w-3.5 shrink-0"
              style={category.color ? { color: category.color } : undefined}
            />
          )}
          {isEditing ? (
            <Input
              ref={inputRef}
              className="flex-1 min-w-0 h-auto rounded-none border-0 border-b border-primary bg-transparent dark:bg-transparent px-0 py-0 text-sm text-foreground shadow-none focus-visible:border-primary focus-visible:ring-0"
              value={currentEditingName}
              autoFocus
              onChange={(e) => setEditingName(e.target.value)}
              onBlur={() => {
                if (skipCommitRef.current) {
                  skipCommitRef.current = false;
                  return;
                }
                handleCommitEditing();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") inputRef.current?.blur();
                if (e.key === "Escape") {
                  handleCancelEditing();
                }
              }}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <span className="flex-1 text-sm truncate cursor-pointer">
              {category.isBuiltin
                ? t(
                    category.order === 1
                      ? "sidebar.categories.randomPick"
                      : "sidebar.categories.favorites",
                  )
                : category.name}
            </span>
          )}
          {category.isBuiltin && category.order === 1 && isSelected && (
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 sm:h-5 sm:w-5 text-muted-foreground hover:text-foreground"
              title={t("sidebar.categories.reroll")}
              onClick={(e) => {
                e.stopPropagation();
                onRandomRefresh();
              }}
            >
              <RefreshCw className="h-4 w-4 sm:h-3 sm:w-3" />
            </Button>
          )}
          {!category.isBuiltin && !isEditing && (
            <div className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 hover-none:opacity-100">
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 sm:h-5 sm:w-5 text-muted-foreground hover:text-foreground"
                title={t("sidebar.categories.addByPrompt")}
                onClick={(e) => {
                  e.stopPropagation();
                  onAddByPrompt(category.id);
                }}
              >
                <Plus className="h-4 w-4 sm:h-3 sm:w-3" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 sm:h-5 sm:w-5 text-muted-foreground hover:text-destructive"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(category.id);
                }}
              >
                <Trash2 className="h-4 w-4 sm:h-3 sm:w-3" />
              </Button>
            </div>
          )}
        </div>
      </ContextMenuTrigger>
      {!category.isBuiltin && (
        <ContextMenuContent
          className="w-48"
          onCloseAutoFocus={(e) => {
            if (!focusInputOnMenuCloseRef.current) return;
            focusInputOnMenuCloseRef.current = false;
            e.preventDefault();
            inputRef.current?.focus();
          }}
        >
          <ContextMenuItem
            onSelect={() => {
              focusInputOnMenuCloseRef.current = true;
              handleStartEditing();
            }}
          >
            {t("sidebar.categories.rename")}
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              {t("sidebar.categories.setColor")}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <div className="flex flex-wrap gap-1.5 p-2">
                {CATEGORY_COLORS.map(({ value, label }) => (
                  <ContextMenuItemPrimitive
                    key={value}
                    asChild
                    onSelect={() =>
                      onSetColor(
                        category.id,
                        category.color === value ? null : value,
                      )
                    }
                  >
                    <button
                      type="button"
                      title={label}
                      className={cn(
                        "h-5 w-5 rounded-full border-2 transition-transform hover:scale-110 focus:outline-none",
                        category.color === value
                          ? "border-foreground"
                          : "border-transparent",
                      )}
                      style={{ backgroundColor: value }}
                    />
                  </ContextMenuItemPrimitive>
                ))}
              </div>
              {category.color && (
                <>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    onSelect={() => onSetColor(category.id, null)}
                  >
                    {t("sidebar.categories.removeColor")}
                  </ContextMenuItem>
                </>
              )}
            </ContextMenuSubContent>
          </ContextMenuSub>
          <ContextMenuSeparator />
          <ContextMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => setDeleteConfirmOpen(true)}
          >
            {t("sidebar.categories.delete")}
          </ContextMenuItem>
        </ContextMenuContent>
      )}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("sidebar.dialog.deleteCategoryTitle")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("sidebar.dialog.deleteCategoryDescription", {
              name: category.name,
            })}
          </p>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{t("common.cancel")}</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setDeleteConfirmOpen(false);
                onDelete(category.id);
              }}
            >
              {t("sidebar.categories.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ContextMenu>
  );
});

interface SidebarFoldersSectionProps {
  folders: FolderRecord[];
  selectedFolderIds?: Set<number>;
  collapsedFolderIds?: Set<number>;
  scanningFolderIds?: Set<number>;
  scanningSubPaths?: Set<string>;
  draggingFolderId: number | null;
  folderDropTargetId: number | null;
  folderDropPosition: "before" | "after";
  scanning?: boolean;
  checkingDuplicates?: boolean;
  isAnalyzing?: boolean;
  pendingFolder?: PendingFolder | null;
  subfoldersByFolder?: Map<number, Subfolder[]>;
  collapsedSubfolderPaths?: Set<string>;
  isSubfolderVisible?: (path: string, folderId: number) => boolean;
  isRootVisible?: (folderId: number) => boolean;
  isFolderPartial?: (folderId: number) => boolean;
  isFolderVisibilityDefault?: boolean;
  onOpenAddFolders: () => void;
  onOpenAddMultipleFolders?: () => void;
  showAddMenu?: boolean;
  onToggle?: (id: number) => void;
  onIsolate?: (id: number) => void;
  onSubfolderIsolate?: (folderId: number, subfolderPath: string) => void;
  onResetVisibility?: () => void;
  onToggleCollapse?: (id: number) => void;
  onRename: (id: number, name: string) => Promise<void>;
  onDeleteRequest: (target: { id: number; name: string }) => void;
  onReveal: (folderId: number) => void;
  onRescan: (folder: FolderRecord) => void;
  onSubfolderRescan?: (folderId: number, subfolderPath: string) => void;
  onRescanAll?: () => void;
  onDragStart: (id: number) => void;
  onDragOver: (id: number, position: "before" | "after") => void;
  onDrop: (id: number, position: "before" | "after") => void;
  onDragEnd: () => void;
  onSubfolderToggle?: (path: string, folderId: number) => void;
  onSubfolderToggleCollapse?: (path: string) => void;
  onRootToggle?: (folderId: number) => void;
}

const SidebarFoldersSection = memo(function SidebarFoldersSection({
  folders,
  selectedFolderIds,
  collapsedFolderIds,
  scanningFolderIds,
  scanningSubPaths,
  draggingFolderId,
  folderDropTargetId,
  folderDropPosition,
  scanning,
  checkingDuplicates,
  isAnalyzing,
  pendingFolder,
  subfoldersByFolder,
  collapsedSubfolderPaths,
  isSubfolderVisible,
  isRootVisible,
  isFolderPartial,
  isFolderVisibilityDefault,
  onOpenAddFolders,
  onOpenAddMultipleFolders,
  showAddMenu,
  onToggle,
  onIsolate,
  onSubfolderIsolate,
  onResetVisibility,
  onToggleCollapse,
  onRename,
  onDeleteRequest,
  onReveal,
  onRescan,
  onSubfolderRescan,
  onRescanAll,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onSubfolderToggle,
  onSubfolderToggleCollapse,
  onRootToggle,
}: SidebarFoldersSectionProps) {
  const { t } = useTranslation();
  const addDisabled = scanning || checkingDuplicates || isAnalyzing;

  return (
    <div className="pt-4 border-t border-border" data-tour="sidebar-folders">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground select-none">
          <FolderPlus className="h-4 w-4" />
          {t("sidebar.sections.folders")}
        </div>
        <div className="flex items-center gap-0.5">
          {onRescanAll && folders.length > 0 && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-muted-foreground hover:text-foreground"
              onClick={onRescanAll}
              disabled={addDisabled}
              title={t("sidebar.folders.rescanAll")}
              aria-label={t("sidebar.folders.rescanAll")}
              data-tour="refresh-all-folders"
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
          )}
        {addDisabled ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground"
            disabled
            title={isAnalyzing ? t("sidebar.folders.addDisabled") : undefined}
          >
            <Loader2 className="h-4 w-4 animate-spin" />
          </Button>
        ) : showAddMenu && onOpenAddMultipleFolders ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 text-muted-foreground hover:text-foreground"
              >
                <Plus className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(e) => e.preventDefault()}
            >
              <DropdownMenuItem onSelect={onOpenAddFolders}>
                {t("sidebar.folders.addOne")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onOpenAddMultipleFolders}>
                {t("sidebar.folders.addMultiple")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground hover:text-foreground"
            onClick={onOpenAddFolders}
          >
            <Plus className="h-4 w-4" />
          </Button>
        )}
        </div>
      </div>
      {isFolderVisibilityDefault === false && onResetVisibility && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full h-7 mb-2 px-2 text-xs text-muted-foreground hover:text-foreground justify-start"
          onClick={onResetVisibility}
          title={t("sidebar.folders.resetVisibility")}
        >
          <RotateCcw className="h-3 w-3 mr-1.5" />
          {t("sidebar.folders.resetVisibility")}
        </Button>
      )}
      {folders.length === 0 && !pendingFolder ? (
        <p className="text-xs text-muted-foreground px-8 select-none">
          {t("sidebar.folders.empty")}
        </p>
      ) : (
        <div className="space-y-1">
          {folders.map((folder) => {
            const subfolders = subfoldersByFolder?.get(folder.id) ?? [];
            const hasChildren = subfolders.length > 0;
            const isCollapsed = collapsedFolderIds?.has(folder.id) ?? false;
            const isDropTarget =
              draggingFolderId !== null &&
              draggingFolderId !== folder.id &&
              folderDropTargetId === folder.id;

            return (
              <div key={folder.id}>
                <SidebarFolderRow
                  folder={folder}
                  depth={0}
                  hasChildren={hasChildren}
                  isCollapsed={isCollapsed}
                  isScanning={scanningFolderIds?.has(folder.id) ?? false}
                  isSelected={selectedFolderIds?.has(folder.id) ?? false}
                  isPartial={isFolderPartial?.(folder.id) ?? false}
                  dragTargetPosition={isDropTarget ? folderDropPosition : null}
                  isDragging={draggingFolderId === folder.id}
                  scanning={scanning || checkingDuplicates}
                  isAnalyzing={isAnalyzing}
                  onRename={onRename}
                  onToggle={onToggle}
                  onIsolate={onIsolate}
                  onToggleCollapse={onToggleCollapse}
                  onDeleteRequest={onDeleteRequest}
                  onReveal={onReveal}
                  onRescan={onRescan}
                  onDragStart={onDragStart}
                  onDragOver={onDragOver}
                  onDrop={onDrop}
                  onDragEnd={onDragEnd}
                  isRootVisible={isRootVisible?.(folder.id) ?? true}
                  onRootToggle={onRootToggle}
                />
                {hasChildren && !isCollapsed && (
                  <div className="mt-1">
                    {(() => {
                      const normPaths = subfolders.map((sf) =>
                        normalizeSubfolderPath(sf.path),
                      );
                      // hasChildren: derive once from parent-of-each-path set
                      // rather than scanning siblings per row.
                      const parentPaths = new Set<string>();
                      for (const p of normPaths) {
                        const idx = p.lastIndexOf("/");
                        if (idx > 0) parentPaths.add(p.slice(0, idx));
                      }
                      // Collapsed prefixes in this folder. localeCompare sort
                      // doesn't guarantee descendants are adjacent (e.g. "/foo"
                      // + "/foo bar" + "/foo/x"), so descendant checks compare
                      // against every collapsed prefix.
                      const collapsedPrefixes: string[] = [];
                      for (const p of normPaths) {
                        if (collapsedSubfolderPaths?.has(p) === true) {
                          collapsedPrefixes.push(p + "/");
                        }
                      }
                      const rows: ReactElement[] = [];
                      for (let i = 0; i < subfolders.length; i++) {
                        const sf = subfolders[i];
                        const normPath = normPaths[i];
                        let hiddenByCollapse = false;
                        for (const prefix of collapsedPrefixes) {
                          if (normPath.startsWith(prefix)) {
                            hiddenByCollapse = true;
                            break;
                          }
                        }
                        if (hiddenByCollapse) continue;
                        const isRowCollapsed =
                          collapsedSubfolderPaths?.has(normPath) === true;
                        rows.push(
                          <SidebarSubfolderRow
                            key={sf.path}
                            subfolder={sf}
                            isVisible={
                              isSubfolderVisible?.(sf.path, sf.folderId) ?? true
                            }
                            hasChildren={parentPaths.has(normPath)}
                            isCollapsed={isRowCollapsed}
                            isolateDisabled={scanning || isAnalyzing}
                            isScanning={
                              scanningSubPaths?.has(subfolderKey(sf.path)) ===
                              true
                            }
                            rescanDisabled={
                              scanning || checkingDuplicates || isAnalyzing
                            }
                            onToggle={onSubfolderToggle}
                            onToggleCollapse={onSubfolderToggleCollapse}
                            onIsolate={onSubfolderIsolate}
                            onRescan={onSubfolderRescan}
                          />,
                        );
                      }
                      return rows;
                    })()}
                  </div>
                )}
              </div>
            );
          })}
          {pendingFolder && (
            <div key="__pending__" className="select-none">
              <div className="group flex items-center gap-1 px-2 py-1 text-xs rounded-md text-muted-foreground opacity-70">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span className="truncate flex-1 ml-0.5">
                  {pendingFolder.name}
                </span>
              </div>
              {pendingFolder.subdirectories.length > 0 && (
                <div className="mt-1">
                  {pendingFolder.subdirectories.map((sub) => (
                    <div
                      key={sub.path}
                      className="flex items-center gap-1 pl-7 pr-2 py-0.5 text-xs text-muted-foreground opacity-50"
                    >
                      <Folder className="h-3 w-3 shrink-0" />
                      <span className="truncate">{sub.name}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

interface SidebarCategoriesSectionProps {
  categories: Category[];
  selectedCategoryId: number | null;
  draggingCategoryId: number | null;
  categoryDropTargetId: number | null;
  onOpenNewCategory: () => void;
  onSelect: (id: number | null) => void;
  onRename: (id: number, name: string) => void;
  onDelete: (id: number) => void;
  onAddByPrompt: (id: number) => void;
  onSetColor: (id: number, color: string | null) => void;
  onRandomRefresh: () => void;
  onDragStart: (id: number) => void;
  onDragOver: (id: number) => void;
  onDrop: (id: number) => void;
  onDragEnd: () => void;
}

const SidebarCategoriesSection = memo(function SidebarCategoriesSection({
  categories,
  selectedCategoryId,
  draggingCategoryId,
  categoryDropTargetId,
  onOpenNewCategory,
  onSelect,
  onRename,
  onDelete,
  onAddByPrompt,
  onSetColor,
  onRandomRefresh,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: SidebarCategoriesSectionProps) {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState("");

  const customCategories = useMemo(
    () => categories.filter((c) => !c.isBuiltin),
    [categories],
  );

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return customCategories;
    return customCategories.filter((c) => c.name.toLowerCase().includes(q));
  }, [customCategories, searchQuery]);

  return (
    <div className="border-t border-border pt-4" data-tour="sidebar-categories">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground select-none">
          <Tag className="h-4 w-4" />
          {t("sidebar.sections.categories")}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground hover:text-foreground"
          onClick={onOpenNewCategory}
        >
          <Plus className="h-4 w-4" />
        </Button>
      </div>
      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={t("sidebar.categories.searchPlaceholder")}
          className="h-7 pl-7 pr-7 text-xs"
        />
        {searchQuery && (
          <button
            type="button"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
            onClick={() => setSearchQuery("")}
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
      <div className="space-y-1">
        {filteredCategories.map((category) => {
          const isSelected = selectedCategoryId === category.id;
          const isDragTarget =
            draggingCategoryId !== null &&
            draggingCategoryId !== category.id &&
            categoryDropTargetId === category.id &&
            !category.isBuiltin;

          return (
            <SidebarCategoryRow
              key={category.id}
              category={category}
              isSelected={isSelected}
              isDragTarget={isDragTarget}
              isDragging={draggingCategoryId === category.id}
              onSelect={onSelect}
              onRename={onRename}
              onDelete={onDelete}
              onAddByPrompt={onAddByPrompt}
              onSetColor={onSetColor}
              onRandomRefresh={onRandomRefresh}
              onDragStart={onDragStart}
              onDragOver={onDragOver}
              onDrop={onDrop}
              onDragEnd={onDragEnd}
            />
          );
        })}
        {filteredCategories.length === 0 && (
          <p className="text-xs text-muted-foreground px-1">
            {searchQuery
              ? t("sidebar.categories.noResults")
              : t("sidebar.categories.empty")}
          </p>
        )}
      </div>
    </div>
  );
});

export const Sidebar = memo(
  forwardRef<SidebarHandle, SidebarProps>(function Sidebar(
    {
      view,
      folderState,
      folderActions,
      categoryState,
      categoryActions,
      isAnalyzing,
      onCheckingDuplicatesChange,
      onClose,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const { appInfo } = useApi();
    const isElectron = appInfo.isElectron;
    const { activeView, onViewChange } = view;
    const {
      folders,
      selectedFolderIds,
      collapsedFolderIds,
      rollbackRequest,
      scanningFolderIds,
      scanningSubPaths,
      scanning,
      subfoldersByFolder,
      collapsedSubfolderPaths,
      isSubfolderVisible,
      isRootVisible,
      isFolderPartial,
      isFolderVisibilityDefault,
    } = folderState;
    const {
      createFolder,
      deleteFolder,
      renameFolder,
      reorderFolders,
      onFolderToggle,
      onFolderIsolate,
      onSubfolderIsolate,
      onResetVisibility,
      onFolderToggleCollapse,
      onFolderRemoved,
      onFolderAdded,
      onFolderCancelled,
      onFolderRescan,
      onSubfolderRescan,
      onRescanAll,
      onSubfolderToggle,
      onSubfolderToggleCollapse,
      onRootToggle,
      seedSubfolders,
    } = folderActions;
    const { categories, selectedCategoryId } = categoryState;
    const {
      onCategorySelect,
      onCategoryCreate,
      onCategoryRename,
      onCategoryDelete,
      onCategoryReorder,
      onCategoryAddByPrompt,
      onCategorySetColor,
      onRandomRefresh,
    } = categoryActions;
    const [isNewCategoryOpen, setIsNewCategoryOpen] = useState(false);
    const [addByPromptCategoryId, setAddByPromptCategoryId] = useState<
      number | null
    >(null);
    const processedRollbackRequestIdRef = useRef<number | null>(null);
    const [deleteFolderTarget, setDeleteFolderTarget] = useState<{
      id: number;
      name: string;
    } | null>(null);
    const [deleteFolderPending, setDeleteFolderPending] = useState(false);
    const [draggingFolderId, setDraggingFolderId] = useState<number | null>(
      null,
    );
    const [folderDropTargetId, setFolderDropTargetId] = useState<number | null>(
      null,
    );
    const [folderDropPosition, setFolderDropPosition] = useState<
      "before" | "after"
    >("after");
    const [draggingCategoryId, setDraggingCategoryId] = useState<number | null>(
      null,
    );
    const [categoryDropTargetId, setCategoryDropTargetId] = useState<
      number | null
    >(null);

    const {
      dialog: duplicateResolutionDialog,
      checkingDuplicates,
      pendingFolder,
      handleFolderRescanWithDuplicateCheck,
      handleSubfolderRescanWithDuplicateCheck,
      handleFolderAddWithDuplicateCheck,
    } = useDuplicateResolutionDialog({
      addFolder: createFolder,
      onFolderAdded,
      onFolderRescan,
      onSubfolderRescan,
      onCheckingDuplicatesChange,
      seedSubfolders,
    });

    const handleRemoveFolder = async (id: number) => {
      try {
        await deleteFolder(id);
        onFolderRemoved?.(id);
        return true;
      } catch (e: unknown) {
        toast.error(
          t("sidebar.errors.folderDeleteFailed", {
            message: e instanceof Error ? e.message : String(e),
          }),
        );
        return false;
      }
    };

    const handleDeleteFolderDialogOpenChange = (open: boolean) => {
      if (!open && !deleteFolderPending) {
        setDeleteFolderTarget(null);
      }
    };

    const handleConfirmDeleteFolder = async () => {
      if (!deleteFolderTarget || deleteFolderPending) return;
      setDeleteFolderPending(true);
      const deleted = await handleRemoveFolder(deleteFolderTarget.id);
      if (deleted) {
        setDeleteFolderTarget(null);
      }
      setDeleteFolderPending(false);
    };

    const handleCancelFolder = useCallback(
      async (id: number) => {
        try {
          await deleteFolder(id);
          onFolderCancelled?.(id);
        } catch (e: unknown) {
          toast.error(
            t("sidebar.errors.folderCancelFailed", {
              message: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      },
      [deleteFolder, onFolderCancelled, t],
    );

    const handleFolderRescanRequest = useCallback(
      async (folderToRescan: FolderRecord) => {
        try {
          await handleFolderRescanWithDuplicateCheck(folderToRescan);
        } catch (e: unknown) {
          toast.error(
            t("error.scanFailed", {
              message: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      },
      [handleFolderRescanWithDuplicateCheck, t],
    );

    const handleSubfolderRescanRequest = useCallback(
      async (folderId: number, subfolderPath: string) => {
        try {
          await handleSubfolderRescanWithDuplicateCheck(folderId, subfolderPath);
        } catch (e: unknown) {
          toast.error(
            t("error.scanFailed", {
              message: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      },
      [handleSubfolderRescanWithDuplicateCheck, t],
    );

    const handleRevealFolderInExplorer = useCallback(
      async (folderId: number) => {
        try {
          await window.folder.revealInExplorer(folderId);
        } catch (e: unknown) {
          toast.error(
            t("error.folderRevealFailed", {
              message: e instanceof Error ? e.message : String(e),
            }),
          );
        }
      },
      [t],
    );

    useEffect(() => {
      if (!rollbackRequest) return;
      if (processedRollbackRequestIdRef.current === rollbackRequest.id) return;
      processedRollbackRequestIdRef.current = rollbackRequest.id;

      void (async () => {
        for (const folderId of rollbackRequest.folderIds) {
          await handleCancelFolder(folderId);
        }
      })();
    }, [handleCancelFolder, rollbackRequest]);

    const [availableFoldersOpen, setAvailableFoldersOpen] = useState(false);
    const [electronAddFolderOpen, setElectronAddFolderOpen] = useState(0);
    const [electronAddMultipleOpen, setElectronAddMultipleOpen] = useState(0);

    const handleOpenAvailableFolders = useCallback(() => {
      if (isElectron) {
        setElectronAddFolderOpen((n) => n + 1);
      } else {
        setAvailableFoldersOpen(true);
      }
    }, [isElectron]);

    const handleOpenAddMultipleFolders = useCallback(() => {
      setElectronAddMultipleOpen((n) => n + 1);
    }, []);

    const handleElectronAddFolderSubmit = useCallback(
      async (name: string, path: string) => {
        await handleFolderAddWithDuplicateCheck(name, path);
      },
      [handleFolderAddWithDuplicateCheck],
    );

    const handleMultiFolderSubmit = useCallback(
      (paths: string[]) => {
        void (async () => {
          let addedCount = 0;
          for (const folderPath of paths) {
            const name =
              folderPath
                .replace(/\\/g, "/")
                .replace(/\/+$/, "")
                .split("/")
                .pop() || folderPath;
            const folderId = await handleFolderAddWithDuplicateCheck(
              name,
              folderPath,
            );
            if (folderId !== null) addedCount++;
          }
          if (addedCount > 0) {
            toast.success(
              t("sidebar.folders.addedMultiple", { count: addedCount }),
            );
          }
        })();
      },
      [handleFolderAddWithDuplicateCheck, t],
    );

    useImperativeHandle(
      ref,
      () => ({
        openFolderDialog: handleOpenAvailableFolders,
      }),
      [handleOpenAvailableFolders],
    );

    const handleCloseNewCategoryDialog = useCallback(() => {
      setIsNewCategoryOpen(false);
    }, []);

    const handleCreateCategory = useCallback(
      (name: string) => {
        const trimmedName = name.trim();
        if (!trimmedName) return;
        onCategoryCreate(trimmedName);
        setIsNewCategoryOpen(false);
      },
      [onCategoryCreate],
    );

    const handleCloseAddByPromptDialog = useCallback(() => {
      setAddByPromptCategoryId(null);
    }, []);

    const handleAddByPromptSubmit = useCallback(
      (categoryId: number, query: string) => {
        const trimmedQuery = query.trim();
        if (!trimmedQuery) return;
        onCategoryAddByPrompt(categoryId, trimmedQuery);
        setAddByPromptCategoryId(null);
      },
      [onCategoryAddByPrompt],
    );

    const handleFolderRename = useCallback(
      async (id: number, name: string) => {
        await renameFolder(id, name);
      },
      [renameFolder],
    );

    const handleDeleteFolderRequest = useCallback(
      (target: { id: number; name: string }) => {
        setDeleteFolderTarget(target);
      },
      [],
    );

    const handleOpenAddByPromptDialog = useCallback((id: number) => {
      setAddByPromptCategoryId(id);
    }, []);

    const handleOpenNewCategoryDialog = useCallback(() => {
      setIsNewCategoryOpen(true);
    }, []);

    const handleFolderDragStart = useCallback((id: number) => {
      setDraggingFolderId(id);
    }, []);

    const handleFolderDragOver = useCallback(
      (id: number, position: "before" | "after") => {
        if (draggingFolderId === null || draggingFolderId === id) return;
        setFolderDropTargetId((prev) => (prev === id ? prev : id));
        setFolderDropPosition(position);
      },
      [draggingFolderId],
    );

    const handleFolderDragEnd = useCallback(() => {
      setDraggingFolderId(null);
      setFolderDropTargetId(null);
      setFolderDropPosition("after");
    }, []);

    const handleFolderDrop = useCallback(
      (targetId: number, position: "before" | "after") => {
        if (draggingFolderId === null || draggingFolderId === targetId) {
          handleFolderDragEnd();
          return;
        }

        const currentIds = folders.map((folder) => folder.id);
        const from = currentIds.indexOf(draggingFolderId);
        let to = currentIds.indexOf(targetId);
        if (from < 0 || to < 0) {
          handleFolderDragEnd();
          return;
        }

        const nextIds = [...currentIds];
        nextIds.splice(from, 1);
        // After removing, recalculate target index
        to = nextIds.indexOf(targetId);
        const insertAt = position === "before" ? to : to + 1;
        nextIds.splice(insertAt, 0, draggingFolderId);
        reorderFolders(nextIds);
        handleFolderDragEnd();
      },
      [draggingFolderId, folders, handleFolderDragEnd, reorderFolders],
    );

    const handleCategoryDragStart = useCallback((id: number) => {
      setDraggingCategoryId(id);
    }, []);

    const handleCategoryDragOver = useCallback(
      (id: number) => {
        if (draggingCategoryId === null || draggingCategoryId === id) return;
        setCategoryDropTargetId((prev) => (prev === id ? prev : id));
      },
      [draggingCategoryId],
    );

    const handleCategoryDragEnd = useCallback(() => {
      setDraggingCategoryId(null);
      setCategoryDropTargetId(null);
    }, []);

    const handleCategoryDrop = useCallback(
      (targetId: number) => {
        if (draggingCategoryId === null || draggingCategoryId === targetId) {
          handleCategoryDragEnd();
          return;
        }

        const customIds = categories
          .filter((cat) => !cat.isBuiltin)
          .map((cat) => cat.id);
        const from = customIds.indexOf(draggingCategoryId);
        const to = customIds.indexOf(targetId);
        if (from < 0 || to < 0) {
          handleCategoryDragEnd();
          return;
        }

        const nextIds = [...customIds];
        const [moved] = nextIds.splice(from, 1);
        nextIds.splice(to, 0, moved);
        onCategoryReorder(nextIds);
        handleCategoryDragEnd();
      },
      [
        categories,
        draggingCategoryId,
        handleCategoryDragEnd,
        onCategoryReorder,
      ],
    );

    return (
      <>
        <aside className="w-full h-full border-r border-border bg-sidebar flex flex-col pt-safe">
          {onClose && (
            <div className="flex items-center justify-between px-3 pt-2 sm:hidden">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg bg-primary/10 shrink-0">
                  <img
                    src={infoImageUrl}
                    alt="Konomi"
                    className="h-full w-full object-cover"
                    draggable={false}
                  />
                </div>
                <span className="text-xl font-extrabold text-foreground select-none">
                  Konomi
                </span>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="h-10 w-10"
                onClick={onClose}
                aria-label={t("common.close")}
              >
                <X className="h-5 w-5" />
              </Button>
            </div>
          )}
          <ScrollArea className="flex-1 min-h-0">
            <div className="p-4 space-y-6">
              {/* Views */}
              <div className="space-y-1" data-tour="sidebar-views">
                {views.map((view) => {
                  const Icon = view.icon;
                  return (
                    <Button
                      key={view.id}
                      variant="ghost"
                      className={cn(
                        "w-full justify-start gap-3 text-muted-foreground hover:text-foreground hover:bg-sidebar-accent",
                        activeView === view.id &&
                          selectedCategoryId === null &&
                          "bg-sidebar-accent text-foreground",
                      )}
                      onClick={() => {
                        onViewChange(view.id);
                      }}
                    >
                      <Icon className="h-4 w-4" />
                      {t(`sidebar.views.${view.id}`)}
                    </Button>
                  );
                })}
                {categories
                  .filter((c) => c.isBuiltin)
                  .sort((a, b) => a.order - b.order)
                  .map((cat) => {
                    const isFavorites = cat.order === 0;
                    const isSelected = selectedCategoryId === cat.id;
                    // Re-roll 버튼을 반드시 Button 바깥에 배치할 것.
                    //
                    // Button(shadcn)의 base CSS에 [&_svg]:pointer-events-none이 있어서
                    // 내부 모든 SVG가 클릭 이벤트를 받지 못한다. 이전에는 <span> 안에
                    // RefreshCw를 넣고 stopPropagation으로 부모 Button 클릭을 막았으나,
                    // SVG에 pointer-events:none이 걸리면 클릭이 SVG를 통과해서 "아래"
                    // 요소를 찾게 되는데, inline <span>이 hit target이 될지 부모
                    // <button>이 될지는 span의 레이아웃 크기에 의존한다.
                    //
                    // Tailwind v4 Vite 플러그인은 dev(on-demand)와 prod(canonical order)에서
                    // CSS 규칙 순서가 달라서, Button의 [&_svg:not(...)]:size-4 와
                    // RefreshCw의 h-3.5 w-3.5 간 cascade 승자가 바뀐다.
                    // → prod에서 SVG 크기가 달라지면 span hit area가 변해 클릭이
                    //   span을 건너뛰고 부모 Button에 직접 도달
                    // → 카테고리 토글(null) → "모든 이미지"로 전환되는 버그 발생.
                    //
                    // 해결: re-roll 버튼을 Button 바깥 absolute로 배치하여
                    // 이벤트 전파 자체를 구조적으로 분리함.
                    return (
                      <div key={cat.id} className="relative flex items-center">
                        <Button
                          variant="ghost"
                          className={cn(
                            "w-full justify-start gap-3 text-muted-foreground hover:text-foreground hover:bg-sidebar-accent",
                            isSelected && "bg-sidebar-accent text-foreground",
                            !isFavorites && isSelected && "pr-9",
                          )}
                          onClick={() =>
                            onCategorySelect(isSelected ? null : cat.id)
                          }
                        >
                          {isFavorites ? (
                            <Star
                              className={cn(
                                "h-4 w-4",
                                isSelected && "fill-current",
                              )}
                            />
                          ) : (
                            <Shuffle className="h-4 w-4" />
                          )}
                          <span className="flex-1 text-left">
                            {t(
                              isFavorites
                                ? "sidebar.categories.favorites"
                                : "sidebar.categories.randomPick",
                            )}
                          </span>
                        </Button>
                        {!isFavorites && isSelected && (
                          <button
                            type="button"
                            className="absolute right-2 p-0.5 rounded-sm text-muted-foreground hover:text-foreground"
                            title={t("sidebar.categories.reroll")}
                            onClick={onRandomRefresh}
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>

              <SidebarFoldersSection
                folders={folders}
                selectedFolderIds={selectedFolderIds}
                collapsedFolderIds={collapsedFolderIds}
                scanningFolderIds={scanningFolderIds}
                scanningSubPaths={scanningSubPaths}
                draggingFolderId={draggingFolderId}
                folderDropTargetId={folderDropTargetId}
                folderDropPosition={folderDropPosition}
                scanning={scanning}
                checkingDuplicates={checkingDuplicates}
                isAnalyzing={isAnalyzing}
                pendingFolder={pendingFolder}
                subfoldersByFolder={subfoldersByFolder}
                collapsedSubfolderPaths={collapsedSubfolderPaths}
                isSubfolderVisible={isSubfolderVisible}
                isRootVisible={isRootVisible}
                isFolderPartial={isFolderPartial}
                isFolderVisibilityDefault={isFolderVisibilityDefault}
                onOpenAddFolders={handleOpenAvailableFolders}
                onOpenAddMultipleFolders={handleOpenAddMultipleFolders}
                showAddMenu={isElectron}
                onToggle={onFolderToggle}
                onIsolate={onFolderIsolate}
                onSubfolderIsolate={onSubfolderIsolate}
                onResetVisibility={onResetVisibility}
                onToggleCollapse={onFolderToggleCollapse}
                onRename={handleFolderRename}
                onDeleteRequest={handleDeleteFolderRequest}
                onReveal={handleRevealFolderInExplorer}
                onRescan={handleFolderRescanRequest}
                onSubfolderRescan={handleSubfolderRescanRequest}
                onRescanAll={onRescanAll}
                onDragStart={handleFolderDragStart}
                onDragOver={handleFolderDragOver}
                onDrop={handleFolderDrop}
                onDragEnd={handleFolderDragEnd}
                onSubfolderToggle={onSubfolderToggle}
                onSubfolderToggleCollapse={onSubfolderToggleCollapse}
                onRootToggle={onRootToggle}
              />

              <SidebarCategoriesSection
                categories={categories}
                selectedCategoryId={selectedCategoryId}
                draggingCategoryId={draggingCategoryId}
                categoryDropTargetId={categoryDropTargetId}
                onOpenNewCategory={handleOpenNewCategoryDialog}
                onSelect={onCategorySelect}
                onRename={onCategoryRename}
                onDelete={onCategoryDelete}
                onAddByPrompt={handleOpenAddByPromptDialog}
                onSetColor={onCategorySetColor}
                onRandomRefresh={onRandomRefresh}
                onDragStart={handleCategoryDragStart}
                onDragOver={handleCategoryDragOver}
                onDrop={handleCategoryDrop}
                onDragEnd={handleCategoryDragEnd}
              />
            </div>
          </ScrollArea>
        </aside>

        <SidebarNewCategoryDialog
          open={isNewCategoryOpen}
          onClose={handleCloseNewCategoryDialog}
          onCreate={handleCreateCategory}
        />

        <SidebarAddByPromptDialog
          key={addByPromptCategoryId ?? "closed"}
          categoryId={addByPromptCategoryId}
          onClose={handleCloseAddByPromptDialog}
          onSubmit={handleAddByPromptSubmit}
        />

        <DuplicateResolutionDialog {...duplicateResolutionDialog} />

        <Dialog
          open={deleteFolderTarget !== null}
          onOpenChange={handleDeleteFolderDialogOpenChange}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("sidebar.dialog.deleteFolderTitle")}</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              {t("sidebar.dialog.deleteFolderDescription", {
                name: deleteFolderTarget?.name ?? "",
              })}
            </p>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="ghost" disabled={deleteFolderPending}>
                  {t("common.cancel")}
                </Button>
              </DialogClose>
              <Button
                variant="destructive"
                onClick={handleConfirmDeleteFolder}
                disabled={deleteFolderPending}
              >
                {deleteFolderPending ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                ) : null}
                {deleteFolderPending
                  ? t("sidebar.dialog.deleting")
                  : t("common.delete")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {isElectron ? (
          <>
            <ElectronFolderAddDialog
              openRequest={electronAddFolderOpen}
              onSubmit={handleElectronAddFolderSubmit}
            />
            <SidebarMultiFolderDialog
              openRequest={electronAddMultipleOpen}
              onSubmit={handleMultiFolderSubmit}
            />
          </>
        ) : (
          <AvailableFoldersDialog
            open={availableFoldersOpen}
            onOpenChange={setAvailableFoldersOpen}
            folders={folders}
          />
        )}
      </>
    );
  }),
);

Sidebar.displayName = "Sidebar";
