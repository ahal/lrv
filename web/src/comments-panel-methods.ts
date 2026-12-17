import { clearEl, el } from './dom';
import {
  commentDisplayText,
  commentEndLine,
  commentLineLabel,
  commentStartLine,
  isOverallComment,
  type ReviewComment,
} from './comments';
import type { Discussion } from './discussions';
import type { ReviewNote } from './review-notes';
import type { AppContext } from './types/app';

const WIDTH_KEY = 'lrv-comments-width';
const MIN_WIDTH = 320;

function setupDrawerResize(panel: HTMLElement, handle: HTMLElement) {
  const saved = Number(localStorage.getItem(WIDTH_KEY));
  if (Number.isFinite(saved) && saved >= MIN_WIDTH) {
    panel.style.width = `${saved}px`;
  }

  const resize = (width: number) => {
    const available = panel.parentElement!.clientWidth;
    panel.style.width = `${Math.max(MIN_WIDTH, Math.min(width, available))}px`;
  };
  const remember = () => localStorage.setItem(WIDTH_KEY, String(panel.offsetWidth));

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) {
      return;
    }
    const start = event.clientX;
    const width = panel.offsetWidth;
    handle.setPointerCapture(event.pointerId);
    const drag = (move: PointerEvent) => resize(width + start - move.clientX);
    handle.addEventListener('pointermove', drag);
    handle.addEventListener(
      'lostpointercapture',
      () => {
        handle.removeEventListener('pointermove', drag);
        if (panel.offsetWidth !== width) {
          remember();
        }
      },
      { once: true },
    );
  });
  handle.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      resize(panel.offsetWidth + (event.key === 'ArrowLeft' ? 20 : -20));
      remember();
    }
  });
  handle.addEventListener('dblclick', () => {
    panel.style.removeProperty('width');
    localStorage.removeItem(WIDTH_KEY);
  });
}

export class CommentsPanelMethods {
  declare commentManager: AppContext['commentManager'];
  declare reviewNoteManager: AppContext['reviewNoteManager'];
  declare discussionManager: AppContext['discussionManager'];
  declare files: AppContext['files'];
  declare openDiffFile: AppContext['openDiffFile'];
  declare buildReviewNoteNode: (note: ReviewNote, view: 'comments') => HTMLElement;
  declare buildDiscussionNode: (discussion: Discussion) => HTMLElement;
  declare commentsPanelOpen: AppContext['commentsPanelOpen'];
  declare isInline: AppContext['isInline'];
  declare commitMessageDrafts: AppContext['commitMessageDrafts'];
  declare commitMessageOpen: AppContext['commitMessageOpen'];
  declare buildCommitLineDraft: AppContext['buildCommitLineDraft'];
  declare renderCommitMessagePanel: AppContext['renderCommitMessagePanel'];

  setupCommentsPanel() {
    const panel = document.getElementById('comments-panel')!;
    setupDrawerResize(panel, document.getElementById('comments-resizer')!);
    const observer = new ResizeObserver(() => this.layoutCommentsPanel());
    observer.observe(panel.parentElement!);
    observer.observe(panel);
    document
      .getElementById('comments-toggle')
      ?.addEventListener('click', () => this.toggleCommentsPanel());
  }

  layoutCommentsPanel() {
    if (!this.commentsPanelOpen) {
      return;
    }
    const panel = document.getElementById('comments-panel')!;
    const available = panel.parentElement!.clientWidth;
    const width = panel.offsetWidth;
    const minDiffWidth = this.isInline ? 700 : 1100;
    const overlay = available - width < minDiffWidth;
    panel.classList.toggle('overlay', overlay);
    // Once the drawer leaves flex layout, keep the diff at the docking threshold.
    document.getElementById('diff-pane')!.style.maxWidth = overlay ? `${minDiffWidth}px` : '';
    const handle = document.getElementById('comments-resizer')!;
    handle.setAttribute('aria-valuemin', String(Math.min(MIN_WIDTH, available)));
    handle.setAttribute('aria-valuemax', String(available));
    handle.setAttribute('aria-valuenow', String(width));
  }

  toggleCommentsPanel() {
    const panel = document.getElementById('comments-panel');
    const toggle = document.getElementById('comments-toggle');
    if (!panel || !toggle) {
      return;
    }
    const focusInPanel = panel.contains(document.activeElement);
    this.commentsPanelOpen = !this.commentsPanelOpen;
    toggle.setAttribute('aria-expanded', String(this.commentsPanelOpen));
    panel.hidden = !this.commentsPanelOpen;
    if (this.commentsPanelOpen) {
      this.layoutCommentsPanel();
      this.commitMessageOpen = false;
      this.renderCommitMessagePanel();
      this.renderCommentsPanel();
      panel.focus({ preventScroll: true });
    } else {
      document.getElementById('diff-pane')!.style.removeProperty('max-width');
      if (focusInPanel) {
        toggle.focus({ preventScroll: true });
      }
      document.getElementById('comments-panel-list')?.replaceChildren();
    }
  }

  openOverallComposer() {
    this.commitMessageOpen = false;
    const commitIdx = this.commentManager.currentCommitIdx;
    const draft = this.commitMessageDrafts.get(commitIdx);
    if (!draft || draft.line !== 1) {
      this.commitMessageDrafts.set(commitIdx, { line: 1, body: '', focus: true });
    } else {
      draft.focus = true;
    }
    if (!this.commentsPanelOpen) {
      this.toggleCommentsPanel();
    } else {
      this.renderCommentsPanel();
    }
    this.renderCommitMessagePanel();
    document.getElementById('comments-overall')?.scrollIntoView({ block: 'nearest' });
  }

  renderCommentsPanel() {
    if (!this.commentsPanelOpen) {
      return;
    }
    const panel = document.getElementById('comments-panel-list');
    if (!panel) {
      return;
    }
    const focused = panel.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : null;
    clearEl(panel);
    const fileOrder = new Map(this.files.map((file, index) => [file.path, index]));
    const order = (entry: ReviewComment) =>
      entry.file === '(commit)' ? -1 : (fileOrder.get(entry.file) ?? this.files.length);
    const compare = (a: ReviewComment, b: ReviewComment) =>
      order(a) - order(b) || commentStartLine(a) - commentStartLine(b);
    const comments = this.commentManager
      .getCommentsForCommitIndexed()
      .sort((a, b) => compare(a.comment, b.comment));
    const notes = this.reviewNoteManager.getNotesForCommit().sort(compare);
    const discussions = this.discussionManager.getForCommit().sort(compare);
    const threadsByNote = new Map<ReviewNote, Discussion[]>();
    const standalone: Discussion[] = [];
    for (const discussion of discussions) {
      const target = discussion.note;
      const note =
        target &&
        notes.find(
          (note) =>
            note.file === discussion.file &&
            note.side === discussion.side &&
            (target.id
              ? note.id === target.id
              : note.body === target.body &&
                (note.origin ?? 'agent') === (target.origin ?? 'agent')),
        );
      if (note) {
        const threads = threadsByNote.get(note) ?? [];
        threads.push(discussion);
        threadsByNote.set(note, threads);
      } else {
        standalone.push(discussion);
      }
    }
    const appendSection = (title: string, rows: HTMLElement[]) => {
      if (rows.length === 0) {
        return;
      }
      panel.appendChild(
        el('section', { className: 'overview-section' }, [el('h2', { text: title }), ...rows]),
      );
    };
    const buildNoteRow = (note: ReviewNote) =>
      el('div', { className: 'overview-note' }, [
        this.buildOverviewLocation(note),
        this.buildReviewNoteNode(note, 'comments'),
        ...(threadsByNote.get(note) ?? []).map((thread) => this.buildDiscussionNode(thread)),
      ]);
    const buildDiscussionRow = (thread: Discussion) =>
      el('div', { className: 'overview-discussion' }, [
        this.buildOverviewLocation(thread),
        this.buildDiscussionNode(thread),
      ]);
    const draft = this.commitMessageDrafts.get(this.commentManager.currentCommitIdx);
    const close = el('button', {
      text: '×',
      attrs: { id: 'comments-close', type: 'button', 'aria-label': 'Close comments' },
    });
    close.onclick = () => this.toggleCommentsPanel();
    const overall = el(
      'section',
      { className: 'overview-section', attrs: { id: 'comments-overall' } },
      [
        el('h2', { text: 'Overall comments' }),
        close,
        ...comments
          .filter(({ comment }) => isOverallComment(comment) && comment !== draft?.editComment)
          .map(({ comment, index }) => this.buildOverviewCommentRow(comment, index)),
        ...notes.filter(isOverallComment).map(buildNoteRow),
        ...standalone.filter(isOverallComment).map(buildDiscussionRow),
      ],
    );
    const write = el('button', { className: 'overall-compose', text: 'Write an overall comment…' });
    write.onclick = () => this.openOverallComposer();
    overall.appendChild(draft?.line === 1 ? this.buildCommitLineDraft(draft) : write);
    panel.appendChild(overall);
    appendSection('Your comments', [
      ...comments
        .filter(({ comment }) => !isOverallComment(comment))
        .map(({ comment, index }) => this.buildOverviewCommentRow(comment, index)),
      ...standalone.filter((thread) => !isOverallComment(thread)).map(buildDiscussionRow),
    ]);
    appendSection(
      'Inline comments',
      notes.filter((note) => !isOverallComment(note)).map(buildNoteRow),
    );
    if (focused?.isConnected) {
      focused.focus({ preventScroll: true });
    }
    if (comments.length === 0 && notes.length === 0 && discussions.length === 0) {
      panel.appendChild(el('div', { className: 'overview-empty', text: 'No comments yet.' }));
    }
  }

  private buildOverviewLocation(entry: ReviewComment) {
    if (entry.file === '(commit)') {
      return isOverallComment(entry)
        ? null
        : el('div', {
            className: 'overview-location',
            text: `Commit message line ${commentLineLabel(entry)}`,
          });
    }
    const location = el('button', {
      className: 'overview-location',
      text: `${entry.file}:${commentLineLabel(entry)}${entry.side === 'old' ? ' (old)' : ''}`,
      attrs: { type: 'button' },
    });
    location.onclick = () => {
      const index = this.files.findIndex((file) => file.path === entry.file);
      void this.openDiffFile(index, { side: entry.side, line: commentEndLine(entry) });
    };
    return location;
  }

  private buildOverviewCommentRow(comment: ReviewComment, index: number) {
    const del = el('button', { className: 'btn-danger', text: 'Delete' });
    del.onclick = () => this.commentManager.removeComment(index);
    const edit = el('button', { className: 'btn-secondary', text: 'Edit' });
    edit.onclick = () => {
      this.commitMessageDrafts.set(this.commentManager.currentCommitIdx, {
        line: 1,
        body: comment.body,
        type: comment.type,
        editComment: comment,
        focus: true,
      });
      this.openOverallComposer();
    };
    return el('div', { className: 'overview-comment' }, [
      this.buildOverviewLocation(comment),
      el('div', { className: 'overview-comment-content' }, [
        el('div', { className: 'overview-comment-body', text: commentDisplayText(comment) }),
        ...(isOverallComment(comment) ? [edit] : []),
        del,
      ]),
    ]);
  }
}
