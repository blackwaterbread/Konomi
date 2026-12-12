import React, { type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Sidebar, type SidebarHandle } from "@/components/sidebar";
import type { Category, Folder } from "@preload/index.d";
import { setElectronMode } from "../helpers/electron-mode";
import { preloadMocks } from "../helpers/preload-mocks";

const useDuplicateResolutionDialogMock = vi.fn();

vi.mock("@/hooks/useDuplicateResolutionDialog", () => ({
  useDuplicateResolutionDialog: () => useDuplicateResolutionDialogMock(),
}));

vi.mock("@/components/duplicate-resolution-dialog", () => ({
  DuplicateResolutionDialog: ({ open }: { open: boolean }) =>
    open ? <div>Duplicate Resolution Dialog</div> : null,
}));

vi.mock("@/components/available-folders-dialog", () => ({
  AvailableFoldersDialog: ({ open }: { open: boolean }) =>
    open ? <div>Available Folders Dialog</div> : null,
}));

vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    disabled,
    onSelect,
    className,
  }: {
    children: React.ReactNode;
    disabled?: boolean;
    onSelect?: () => void;
    className?: string;
  }) => (
    <button
      type="button"
      disabled={disabled}
      className={className}
      onClick={() => onSelect?.()}
    >
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
  ContextMenuSub: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuSubTrigger: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuSubContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuItemPrimitive: ({
    children,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- pulled out so it is not spread onto the DOM <button>
    asChild,
    onSelect,
    ...props
  }: {
    children: React.ReactNode;
    asChild?: boolean;
    onSelect?: () => void;
    [key: string]: unknown;
  }) => (
    <button type="button" onClick={() => onSelect?.()} {...props}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: ({
    children,
    asChild,
  }: {
    children: React.ReactNode;
    asChild?: boolean;
  }) => <>{asChild ? children : <button type="button">{children}</button>}</>,
  DropdownMenuContent: ({
    children,
  }: {
    children: React.ReactNode;
    align?: string;
    onCloseAutoFocus?: (e: Event) => void;
  }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
  }: {
    children: React.ReactNode;
    onSelect?: () => void;
  }) => (
    <button type="button" onClick={() => onSelect?.()}>
      {children}
    </button>
  ),
}));

function createFolder(id: number, name = `Folder ${id}`): Folder {
  return {
    id,
    name,
    path: `C:\\images\\folder-${id}`,
    createdAt: new Date("2026-03-20T12:00:00.000Z"),
  };
}

function createCategory(
  id: number,
  name: string,
  overrides: Partial<Category> = {},
): Category {
  return {
    id,
    name,
    isBuiltin: false,
    order: id,
    color: null,
    ...overrides,
  };
}

function createDuplicateDialogModel() {
  return {
    open: false,
    mode: "folderAdd" as const,
    items: [],
    choices: {},
    bulkDecision: "existing" as const,
    resolving: false,
    pageIndex: 0,
    preview: null,
    onOpenChange: vi.fn(),
    onApplyAll: vi.fn(),
    onSelectBulkDecision: vi.fn(),
    onPrevPage: vi.fn(),
    onNextPage: vi.fn(),
    onSetChoice: vi.fn(),
    onResolve: vi.fn().mockResolvedValue(undefined),
    onOpenPreview: vi.fn(),
    onPreviewOpenChange: vi.fn(),
  };
}

type SidebarOverrides = Partial<
  Omit<
    ComponentProps<typeof Sidebar>,
    | "view"
    | "folderState"
    | "folderActions"
    | "categoryState"
    | "categoryActions"
  >
> & {
  view?: Partial<ComponentProps<typeof Sidebar>["view"]>;
  folderState?: Partial<ComponentProps<typeof Sidebar>["folderState"]>;
  folderActions?: Partial<ComponentProps<typeof Sidebar>["folderActions"]>;
  categoryState?: Partial<ComponentProps<typeof Sidebar>["categoryState"]>;
  categoryActions?: Partial<ComponentProps<typeof Sidebar>["categoryActions"]>;
};

function renderSidebar(overrides: SidebarOverrides = {}) {
  const ref = React.createRef<SidebarHandle>();
  const baseProps: ComponentProps<typeof Sidebar> = {
    view: {
      activeView: "all",
      onViewChange: vi.fn(),
    },
    folderState: {
      folders: [createFolder(1), createFolder(2)],
      selectedFolderIds: new Set(),
      rollbackRequest: null,
      scanningFolderIds: new Set(),
      scanning: false,
    },
    folderActions: {
      createFolder: vi.fn(),
      addFolders: vi.fn().mockResolvedValue({ added: [], errors: [] }),
      deleteFolder: vi.fn().mockResolvedValue(undefined),
      renameFolder: vi.fn().mockResolvedValue(undefined),
      reorderFolders: vi.fn(),
      onFolderToggle: vi.fn(),
      onFolderRemoved: vi.fn(),
      onFolderAdded: vi.fn(),
      onFolderCancelled: vi.fn(),
      onFolderRescan: vi.fn(),
    },
    categoryState: {
      categories: [],
      selectedCategoryId: null,
    },
    categoryActions: {
      onCategorySelect: vi.fn(),
      onCategoryCreate: vi.fn(),
      onCategoryRename: vi.fn(),
      onCategoryDelete: vi.fn(),
      onCategoryReorder: vi.fn(),
      onCategoryAddByPrompt: vi.fn(),
      onCategorySetColor: vi.fn(),
      onRandomRefresh: vi.fn(),
    },
    isAnalyzing: false,
  };
  const props: ComponentProps<typeof Sidebar> = {
    ...baseProps,
    ...overrides,
    view: {
      ...baseProps.view,
      ...overrides.view,
    },
    folderState: {
      ...baseProps.folderState,
      ...overrides.folderState,
    },
    folderActions: {
      ...baseProps.folderActions,
      ...overrides.folderActions,
    },
    categoryState: {
      ...baseProps.categoryState,
      ...overrides.categoryState,
    },
    categoryActions: {
      ...baseProps.categoryActions,
      ...overrides.categoryActions,
    },
  };

  return {
    ...render(<Sidebar ref={ref} {...props} />),
    props,
    ref,
  };
}

describe("Sidebar", () => {
  beforeEach(() => {
    useDuplicateResolutionDialogMock.mockReset();
    useDuplicateResolutionDialogMock.mockReturnValue({
      dialog: createDuplicateDialogModel(),
      folderAddResolvedSeq: 0,
      handleFolderAddWithDuplicateCheck: vi.fn().mockResolvedValue(undefined),
      handleFolderRescanWithDuplicateCheck: vi
        .fn()
        .mockResolvedValue(undefined),
    });

  });

  it("processes rollback requests once per request id", async () => {
    const deleteFolder = vi.fn().mockResolvedValue(undefined);
    const onFolderCancelled = vi.fn();

    const { rerender, props } = renderSidebar({
      folderActions: {
        deleteFolder,
        onFolderCancelled,
      },
      folderState: {
        rollbackRequest: { id: 1, folderIds: [1, 2] },
      },
    });

    await waitFor(() => expect(deleteFolder).toHaveBeenCalledTimes(2));
    expect(onFolderCancelled).toHaveBeenCalledWith(1);
    expect(onFolderCancelled).toHaveBeenCalledWith(2);

    rerender(
      <Sidebar
        {...props}
        folderActions={{
          ...props.folderActions,
          onFolderCancelled,
        }}
        folderState={{
          ...props.folderState,
          rollbackRequest: { id: 1, folderIds: [1, 2] },
        }}
      />,
    );

    await waitFor(() => expect(deleteFolder).toHaveBeenCalledTimes(2));

    rerender(
      <Sidebar
        {...props}
        folderActions={{
          ...props.folderActions,
          onFolderCancelled,
        }}
        folderState={{
          ...props.folderState,
          rollbackRequest: { id: 2, folderIds: [2] },
        }}
      />,
    );

    await waitFor(() => expect(deleteFolder).toHaveBeenCalledTimes(3));
    expect(onFolderCancelled).toHaveBeenCalledTimes(3);
  });

  it("switches views through the provided handler", async () => {
    const user = userEvent.setup();
    const onViewChange = vi.fn();

    renderSidebar({
      view: {
        activeView: "all",
        onViewChange,
      },
      categoryState: {
        selectedCategoryId: 9,
        categories: [createCategory(9, "Portraits")],
      },
    });

    await user.click(screen.getByRole("button", { name: "Recent" }));

    expect(onViewChange).toHaveBeenCalledWith("recent");
  });

  it("toggles custom category selection and rerolls the random builtin category", async () => {
    const user = userEvent.setup();
    const onCategorySelect = vi.fn();
    const onRandomRefresh = vi.fn();
    const categories = [
      createCategory(1, "Random", { isBuiltin: true, order: 1 }),
      createCategory(2, "Portraits"),
    ];

    const { rerender, props } = renderSidebar({
      categoryState: {
        categories,
        selectedCategoryId: 1,
      },
      categoryActions: {
        onCategorySelect,
        onRandomRefresh,
      },
    });

    await user.click(screen.getByTitle("Pick Again"));
    expect(onRandomRefresh).toHaveBeenCalledTimes(1);

    rerender(
      <Sidebar
        {...props}
        categoryState={{
          ...props.categoryState,
          categories,
          selectedCategoryId: 2,
        }}
        categoryActions={{
          ...props.categoryActions,
          onCategorySelect,
          onRandomRefresh,
        }}
      />,
    );

    await user.click(screen.getByText("Portraits"));
    expect(onCategorySelect).toHaveBeenCalledWith(null);
  });

  it("routes folder rescans through the duplicate-resolution guard", async () => {
    const user = userEvent.setup();
    const folder = createFolder(1, "Primary Folder");
    const handleFolderRescanWithDuplicateCheck = vi
      .fn()
      .mockResolvedValue(undefined);

    useDuplicateResolutionDialogMock.mockReturnValue({
      dialog: createDuplicateDialogModel(),
      folderAddResolvedSeq: 0,
      handleFolderAddWithDuplicateCheck: vi.fn().mockResolvedValue(undefined),
      handleFolderRescanWithDuplicateCheck,
    });

    renderSidebar({
      folderState: {
        folders: [folder],
      },
    });

    // The row exposes rescan twice — a hover button and a context-menu item —
    // so both entry points are asserted to route through the guard.
    const rescanControls = screen.getAllByRole("button", {
      name: "Rescan Folder",
    });
    expect(rescanControls).toHaveLength(2);
    for (const control of rescanControls) {
      await user.click(control);
    }

    expect(handleFolderRescanWithDuplicateCheck).toHaveBeenCalledTimes(2);
    expect(handleFolderRescanWithDuplicateCheck).toHaveBeenCalledWith(folder);
  });

  it("opens the available folders dialog through the imperative handle", async () => {
    const { ref } = renderSidebar();

    ref.current?.openFolderDialog();

    await waitFor(() =>
      expect(screen.getByText("Available Folders Dialog")).toBeInTheDocument(),
    );
  });

  it("opens available folders dialog via plus button", async () => {
    const user = userEvent.setup();

    renderSidebar();

    // The "+" button in the folders section header
    const addButtons = screen.getAllByRole("button").filter(
      (btn) => btn.querySelector(".lucide-plus") !== null,
    );
    expect(addButtons.length).toBeGreaterThan(0);
    await user.click(addButtons[0]);

    await waitFor(() =>
      expect(screen.getByText("Available Folders Dialog")).toBeInTheDocument(),
    );
  });

  it("disables folder add button while analyzing", () => {
    renderSidebar({ isAnalyzing: true });

    // When analyzing, a disabled spinner button replaces the enabled add button
    const disabledButtons = screen.getAllByRole("button").filter(
      (btn) =>
        (btn as HTMLButtonElement).disabled
        && btn.querySelector(".animate-spin") !== null,
    );
    expect(disabledButtons.length).toBeGreaterThan(0);
  });

  it("hides Open-in-Explorer but keeps Delete folder in browser mode", () => {
    // The web server removes a folder whose volume is gone only on request.
    renderSidebar({ folderState: { folders: [createFolder(1, "Primary")] } });

    expect(
      screen.queryByRole("button", { name: "Open in Explorer" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Delete Folder" }),
    ).toBeInTheDocument();
  });

  it("shows Open-in-Explorer and Delete folder items in electron mode", () => {
    setElectronMode(true);
    renderSidebar({ folderState: { folders: [createFolder(1, "Primary")] } });

    expect(
      screen.getByRole("button", { name: "Open in Explorer" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Delete Folder" }),
    ).toBeInTheDocument();
  });

  it("re-enables the Electron add-folder button once a pending submit settles", async () => {
    setElectronMode(true);
    const user = userEvent.setup();
    let settleSubmit!: (folderId: number | null) => void;
    const handleFolderAddWithDuplicateCheck = vi.fn(
      () =>
        new Promise<number | null>((resolve) => {
          settleSubmit = resolve;
        }),
    );
    useDuplicateResolutionDialogMock.mockReturnValue({
      dialog: createDuplicateDialogModel(),
      folderAddResolvedSeq: 0,
      handleFolderAddWithDuplicateCheck,
      handleFolderRescanWithDuplicateCheck: vi
        .fn()
        .mockResolvedValue(undefined),
    });
    let settleBrowse!: (path: string | null) => void;
    preloadMocks.dialog.selectDirectory
      .mockResolvedValueOnce("C:\\images\\first")
      .mockImplementationOnce(
        () =>
          new Promise<string | null>((resolve) => {
            settleBrowse = resolve;
          }),
      );

    const { ref } = renderSidebar();

    act(() => ref.current?.openFolderDialog());
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Browse" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Add" })).toBeEnabled(),
    );

    // The native folder picker is not modal: a second Browse can still be
    // open when the first folder is submitted, and fill the path afterwards.
    await user.click(within(dialog).getByRole("button", { name: "Browse" }));
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(handleFolderAddWithDuplicateCheck).toHaveBeenCalledWith(
      "first",
      "C:\\images\\first",
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    await act(async () => settleBrowse("C:\\images\\second"));

    act(() => ref.current?.openFolderDialog());
    dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByPlaceholderText("Folder name"),
      "second",
    );
    const addButton = within(dialog).getByRole("button", { name: "Add" });
    expect(addButton).toBeDisabled();

    await act(async () => settleSubmit(1));

    await waitFor(() => expect(addButton).toBeEnabled());
    await user.click(addButton);
    expect(handleFolderAddWithDuplicateCheck).toHaveBeenLastCalledWith(
      "second",
      "C:\\images\\second",
    );
  });
});
