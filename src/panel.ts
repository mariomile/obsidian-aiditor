/**
 * Right-sidebar annotations panel (design §5): lists annotations for the
 * active note, with filter tabs Active / Resolved / Orphaned and live counts.
 * Clicking an item scrolls the editor to the block and opens the popover.
 * Orphaned items show their stored quote plus Re-anchor (opens the popover,
 * which owns the actual re-anchor-to-selection flow, design §6) and Delete
 * (direct `store.delete`) actions. A global cross-vault view is explicitly
 * deferred (design §1) — this view only ever lists the active note.
 */

import { ItemView, MarkdownView, Notice, setIcon, WorkspaceLeaf, type App } from 'obsidian';
import type { Annotation, AnnotationStatus } from './model.ts';
import type { AnnotationVaultStore } from './store.ts';
import type { VirtualElement } from '@floating-ui/dom';
import {
  PANEL_TABS,
  tabLabelWithCount,
  emptyStateMessage,
  countsForNote,
  itemsForTab,
  truncate,
  relativeTime,
} from './panel-core.ts';

export const VIEW_TYPE_AIDITOR_PANEL = 'aiditor-panel';

const QUOTE_TRUNCATE_LEN = 80;
const BODY_TRUNCATE_LEN = 140;

export interface PanelHost {
  app: App;
  store: AnnotationVaultStore;
  openPopover: (annotationId: string, anchor: VirtualElement) => void;
}

export class AIditorPanelView extends ItemView {
  private tab: AnnotationStatus = 'active';
  private lastNotePath: string | null = null;
  private unsubStore: (() => void) | null = null;

  constructor(leaf: WorkspaceLeaf, private host: PanelHost) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_AIDITOR_PANEL;
  }
  getDisplayText(): string {
    return 'AIditor annotations';
  }
  getIcon(): string {
    return 'message-square-text';
  }

  async onOpen(): Promise<void> {
    this.unsubStore = this.host.store.onChange(() => this.render());
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.render()));
    this.render();
  }

  async onClose(): Promise<void> {
    this.unsubStore?.();
    this.unsubStore = null;
  }

  /**
   * The note the panel lists. Clicking inside the panel makes the panel the
   * active leaf, so the active Markdown view alone would go null on every
   * click and the list would vanish (issue #8). The last note seen stays the
   * panel's note while it is still open in some Markdown leaf.
   */
  private activeNotePath(): string | null {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.file) {
      this.lastNotePath = view.file.path;
      return this.lastNotePath;
    }
    if (this.lastNotePath && this.leafForNote(this.lastNotePath)) return this.lastNotePath;
    this.lastNotePath = null;
    return null;
  }

  /** A Markdown leaf already showing the note, so focusing it reuses the tab. */
  private leafForNote(path: string): WorkspaceLeaf | null {
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === path) return leaf;
    }
    return null;
  }

  render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass('aiditor-panel');

    const notePath = this.activeNotePath();
    const counts = countsForNote(this.host.store.getStore(), notePath);

    const tabsEl = root.createDiv({
      cls: 'aiditor-panel-tabs',
      attr: { role: 'tablist', 'aria-label': 'Annotation status' },
    });
    for (const status of PANEL_TABS) {
      const tabBtn = tabsEl.createEl('button', {
        cls: `aiditor-panel-tab${status === this.tab ? ' is-active' : ''}`,
        attr: {
          type: 'button',
          role: 'tab',
          'aria-selected': String(status === this.tab),
        },
      });
      tabBtn.createSpan({ cls: 'aiditor-panel-tab-label', text: tabLabelWithCount(status, counts[status]) });
      tabBtn.addEventListener('click', () => {
        this.tab = status;
        this.render();
      });
    }

    const listEl = root.createDiv({ cls: 'aiditor-panel-list' });

    if (!notePath) {
      listEl.createDiv({ cls: 'aiditor-panel-empty', text: 'Open a note to see its annotations.' });
      return;
    }

    const items = itemsForTab(this.host.store.getStore(), this.tab, notePath);
    if (items.length === 0) {
      listEl.createDiv({ cls: 'aiditor-panel-empty', text: emptyStateMessage(this.tab) });
      return;
    }

    for (const a of items) {
      this.renderItem(listEl, a);
    }
  }

  private renderItem(parent: HTMLElement, a: Annotation): void {
    const item = parent.createDiv({ cls: 'aiditor-panel-item' });
    const open = item.createEl('button', {
      cls: 'aiditor-panel-item-main',
      attr: { type: 'button', 'aria-label': 'Open annotation' },
    });
    if (a.quote) {
      open.createDiv({ cls: 'aiditor-panel-item-quote', text: truncate(a.quote, QUOTE_TRUNCATE_LEN) });
    }
    open.createDiv({
      cls: 'aiditor-panel-item-body',
      text: a.body ? truncate(a.body, BODY_TRUNCATE_LEN) : '(empty annotation)',
    });
    open.createDiv({ cls: 'aiditor-panel-item-time', text: relativeTime(a.updated, Date.now()) });

    if (a.status === 'orphaned') {
      this.renderOrphanActions(item, a);
      // Orphaned items still open the popover on click (e.g. clicking the
      // quote/body), but the action row below stops click-through so
      // Re-anchor/Delete don't also trigger the scroll-and-open flow.
    }

    open.addEventListener('click', () => {
      void this.openAndFocus(a, item);
    });
  }

  private renderOrphanActions(item: HTMLElement, a: Annotation): void {
    const actions = item.createDiv({ cls: 'aiditor-panel-item-actions' });

    const reanchorBtn = actions.createEl('button', {
      cls: 'aiditor-panel-item-action',
      attr: { type: 'button', 'aria-label': 'Re-anchor' },
    });
    setIcon(reanchorBtn, 'link');
    reanchorBtn.createSpan({ text: 'Re-anchor' });
    reanchorBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // Re-anchoring needs a live text selection in the editor; the popover
      // owns that flow (design §6) — the panel opens it rather than
      // duplicating selection-capture logic here.
      const rect = reanchorBtn.getBoundingClientRect();
      this.host.openPopover(a.id, { getBoundingClientRect: () => rect });
      new Notice('AIditor: select the new text in the note, then click "Re-anchor to selection".');
    });

    const deleteBtn = actions.createEl('button', {
      cls: 'aiditor-panel-item-action aiditor-panel-item-action--danger',
      attr: { type: 'button', 'aria-label': 'Delete' },
    });
    setIcon(deleteBtn, 'trash-2');
    const deleteLabel = deleteBtn.createSpan({ text: 'Delete' });
    let armed = false;
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        deleteBtn.addClass('is-armed');
        deleteLabel.setText('Confirm delete');
        return;
      }
      this.host.store.delete(a.id);
    });
  }

  private async openAndFocus(a: Annotation, anchorEl: HTMLElement): Promise<void> {
    // Measured first: focusing the note fires active-leaf-change, the panel
    // re-renders and this item leaves the DOM (a detached rect is all zeros,
    // which would pin the popover to the window's top-left corner).
    const rect = anchorEl.getBoundingClientRect();
    const file = this.app.vault.getFileByPath(a.notePath);
    if (file) {
      let leaf = this.leafForNote(file.path);
      if (!leaf) {
        leaf = this.app.workspace.getLeaf(false);
        await leaf.openFile(file);
      }
      // Hand focus back to the note: the click left it on the panel.
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
      const view = leaf.view instanceof MarkdownView ? leaf.view : null;
      const lineIdx = findLineForBlockId(view?.editor.getValue() ?? '', a.blockId);
      if (view && lineIdx !== null) {
        view.editor.setCursor({ line: lineIdx, ch: 0 });
        view.editor.scrollIntoView({ from: { line: lineIdx, ch: 0 }, to: { line: lineIdx, ch: 0 } }, true);
      }
    }
    this.host.openPopover(a.id, { getBoundingClientRect: () => rect });
  }
}

/** Finds the 0-based line index of the block a `^ai-<id>` anchors (the line above the marker). */
function findLineForBlockId(noteText: string, blockId: string): number | null {
  const lines = noteText.split('\n');
  const marker = `^${blockId}`;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.trim() === marker) {
      // The block content is the nearest non-blank line above the marker.
      for (let j = i - 1; j >= 0; j--) {
        if (lines[j]?.trim() !== '') return j;
      }
      return Math.max(0, i - 1);
    }
  }
  return null;
}
