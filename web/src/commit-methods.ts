import { clearEl, el } from './dom';
import {
  commentDisplayText,
  commentEndLine,
  commentLineLabel,
  commentSeverityBadge,
  isOverallComment,
} from './comments';
import type { ReviewComment } from './comments';
import { appendLinkifiedText } from './linkify';
import { MOD_KEY_LABEL } from './platform';
import type { AppContext, CommitMessageDraft } from './types/app';
import { buildCommentForm, errorText, type CommentFormAction } from './comment-form';
import type { Discussion } from './discussions';
import type { ReviewNote } from './review-notes';

// Keep the live form (including errors and pending actions) across Comments view updates.
const draftForms = new WeakMap<CommitMessageDraft, HTMLElement>();

export class CommitMethods {
  declare commentManager: AppContext['commentManager'];
  declare reviewNoteManager: AppContext['reviewNoteManager'];
  declare currentFileIsCommit: boolean;
  declare _commitViewEl: HTMLElement | null;
  declare resetFileView: AppContext['resetFileView'];
  declare renderFileList: () => void;
  declare renderCommitMessagePanel: AppContext['renderCommitMessagePanel'];
  declare buildReviewNoteNode: (note: ReviewNote) => HTMLElement;
  declare renderCommentsPanel: AppContext['renderCommentsPanel'];
  declare openOverallComposer: AppContext['openOverallComposer'];
  declare commitMessageDrafts: AppContext['commitMessageDrafts'];
  declare discussionManager: AppContext['discussionManager'];
  declare buildDiscussionNode: (discussion: Discussion) => HTMLElement;
  declare deleteDiscussion: AppContext['deleteDiscussion'];
  declare summarizeDiscussion: AppContext['summarizeDiscussion'];
  declare agentAttached: boolean;
  declare commitMessageOpen: boolean;

  buildCommitMessageCard(msgText: string) {
    const commitIdx = this.commentManager.currentCommitIdx;
    const currentDraft = this.commitMessageDrafts.get(commitIdx);
    const discussions = this.discussionManager
      .getForFile('(commit)')
      .filter((entry) => !isOverallComment(entry));
    const comments = this.commentManager
      .getCommentsForFileIndexed('(commit)')
      .filter(({ comment }) => !isOverallComment(comment));
    const notes = this.reviewNoteManager
      .getNotesForFile('(commit)')
      .filter((entry) => !isOverallComment(entry));
    const card = el('div', { className: 'commit-message-card' });
    card.appendChild(
      el('div', { className: 'commit-message-card-header' }, [
        el('span', { className: 'commit-message-card-title', text: 'Commit message' }),
        el('span', { className: 'commit-message-card-hint', text: 'Click a line to comment' }),
      ]),
    );

    if (!msgText) {
      card.appendChild(el('div', { className: 'commit-message-empty', text: '(no message)' }));
      return card;
    }
    const msgContainer = el('div', { className: 'commit-message-body' });
    const lines = msgText.split('\n');
    lines.forEach((lineText, lineIndex) => {
      const lineNum = lineIndex + 1;
      const lineDiv = el('div', { className: 'commit-message-line' });
      const lineNumber = el('span', {
        className: 'commit-message-line-number',
        text: String(lineNum),
      });
      const lineContent = el('span', { className: 'commit-message-line-text' });
      appendLinkifiedText(lineContent, lineText || ' ');
      const commentButton = el('button', {
        className: 'commit-message-comment-button',
        text: 'Comment',
        attrs: {
          type: 'button',
          'aria-label': `Comment on commit message line ${lineNum}`,
        },
      });
      commentButton.onclick = () => this.openCommitLineDraft(lineNum);
      lineDiv.append(lineNumber, lineContent, commentButton);
      lineDiv.addEventListener('click', (event) => {
        const target = event.target as Element | null;
        if (target?.closest('a, button')) {
          return;
        }
        this.openCommitLineDraft(lineNum);
      });
      msgContainer.appendChild(lineDiv);

      // Comments sit under their last line; ones past the end go under the last line.
      const isLast = lineNum === lines.length;
      const underLine = (entry: { line: ReviewComment['line'] }) => {
        const end = commentEndLine(entry);
        return end === lineNum || (isLast && end > lineNum);
      };
      const thread = comments.filter(({ comment }) => underLine(comment));
      const lineDiscussions = discussions.filter(underLine);
      const lineNotes = notes.filter(underLine);
      const draft =
        currentDraft && currentDraft.line !== 1 && underLine(currentDraft) ? currentDraft : null;
      if (thread.length > 0 || lineDiscussions.length > 0 || lineNotes.length > 0 || draft) {
        const threadEl = el('div', { className: 'commit-message-thread' });
        thread
          .filter(({ comment }) => comment !== draft?.editComment)
          .forEach(({ comment, index }) =>
            threadEl.appendChild(this.buildCommitLineComment(comment, index)),
          );
        lineNotes.forEach((note) => threadEl.appendChild(this.buildReviewNoteNode(note)));
        lineDiscussions.forEach((discussion) =>
          threadEl.appendChild(this.buildDiscussionNode(discussion)),
        );
        if (draft) {
          threadEl.appendChild(this.buildCommitLineDraft(draft));
        }
        msgContainer.appendChild(threadEl);
      }
    });
    card.appendChild(msgContainer);
    return card;
  }

  openCommitLineDraft(lineNum: number) {
    if (lineNum === 1) {
      this.openOverallComposer();
      return;
    }
    const commitIdx = this.commentManager.currentCommitIdx;
    const draft = this.commitMessageDrafts.get(commitIdx);
    if (!draft || draft.line !== lineNum || draft.editComment || draft.discussion) {
      this.commitMessageDrafts.set(commitIdx, { line: lineNum, body: '', focus: true });
    } else {
      draft.focus = true;
    }
    this.refreshCommitDraft();
  }

  openCommitDiscussionDraft(discussion: Discussion) {
    this.commitMessageDrafts.set(this.commentManager.currentCommitIdx, {
      line: discussion.line,
      body: '',
      discussion,
      focus: true,
    });
    if (isOverallComment(discussion)) {
      this.openOverallComposer();
    } else {
      this.commitMessageOpen = true;
      this.refreshCommitDraft();
    }
  }

  refreshCommitDraft() {
    this.renderCommitMessagePanel();
    this.renderCommentsPanel();
  }

  buildCommitLineDraft(draft: CommitMessageDraft) {
    const cached = draftForms.get(draft);
    if (cached) {
      if (draft.focus) {
        draft.focus = false;
        queueMicrotask(() => cached.querySelector('textarea')?.focus());
      }
      return cached;
    }
    const commitIdx = this.commentManager.currentCommitIdx;
    const reset = () => {
      if (this.commitMessageDrafts.get(commitIdx) === draft) {
        this.commitMessageDrafts.delete(commitIdx);
        this.refreshCommitDraft();
      }
    };
    const alternatives: CommentFormAction[] = draft.editComment
      ? [
          {
            label: 'Delete',
            variant: 'danger',
            className: 'delete-btn',
            needsText: false,
            run: () => {
              const index = this.commentManager.comments.indexOf(draft.editComment!);
              if (index >= 0) {
                this.commentManager.removeComment(index);
              }
              reset();
            },
          },
        ]
      : draft.discussion
        ? [
            {
              label: 'Summarize',
              className: 'summarize-btn',
              busyLabel: 'Summarizing…',
              busy: draft.summarizing,
              needsText: false,
              run: async () => {
                draft.summarizing = true;
                delete draft.error;
                try {
                  const summary = await this.summarizeDiscussion(draft.discussion!);
                  draft.body = summary.body;
                  draft.type = summary.type ?? draft.type;
                } catch (err) {
                  draft.error = errorText(err, 'Failed to request a summary. Try again.');
                } finally {
                  delete draft.summarizing;
                  draftForms.delete(draft);
                  this.refreshCommitDraft();
                }
              },
            },
          ]
        : [
            {
              label: 'Discuss',
              className: 'discuss-btn',
              failure: 'Failed to send discussion. Try again.',
              altShortcut: {
                enabled: () => this.agentAttached,
              },
              run: async (body) => {
                await this.discussionManager.send({
                  file: '(commit)',
                  line: draft.line,
                  side: 'new',
                  body,
                  ...(commitIdx === null ? {} : { commit_idx: commitIdx }),
                });
                reset();
              },
            },
          ];
    const form = buildCommentForm({
      className: 'stacked-comment-form commit-message-comment-form',
      value: draft.body,
      showCommentType: !draft.editComment?.in_reply_to,
      commentType: draft.type,
      onTypeChange: (type) => {
        draft.type = type;
      },
      error: draft.error,
      placeholder: 'Add a comment…',
      submit: {
        label: 'Save',
        run: async (body, type) => {
          if (draft.discussion) {
            await this.deleteDiscussion(draft.discussion);
          }
          if (draft.editComment) {
            const index = this.commentManager.comments.indexOf(draft.editComment);
            if (index < 0) {
              throw new Error('This comment has been deleted. Copy your text before cancelling.');
            }
            this.commentManager.updateComment(index, body, type);
          } else {
            this.commentManager.addComment({
              file: '(commit)',
              line: draft.line,
              side: 'new',
              body,
              type,
              ...(commitIdx === null ? {} : { commit_idx: commitIdx }),
            });
          }
          reset();
        },
      },
      alternatives,
      onCancel: reset,
      onInput: (body) => {
        draft.body = body;
      },
    });
    if (draft.focus) {
      draft.focus = false;
      queueMicrotask(() => form.textarea.isConnected && form.textarea.focus());
    }
    draftForms.set(draft, form.root);
    return form.root;
  }

  private buildCommitLineComment(comment: ReviewComment, index: number) {
    const box = el('div', { className: 'stacked-comment-box' });
    const meta = el('div', {
      className: 'stacked-comment-meta',
      text: `Line ${commentLineLabel(comment)}`,
    });
    const severity = commentSeverityBadge(comment.type);
    if (severity) {
      meta.appendChild(severity);
    }
    const body = el('div', {
      className: 'stacked-comment-body',
      text: commentDisplayText(comment, false),
    });
    const edit = el('button', { className: 'stacked-comment-edit btn-secondary', text: 'Edit' });
    const del = el('button', { className: 'stacked-comment-del btn-danger', text: 'Delete' });
    edit.onclick = () => {
      this.commitMessageDrafts.set(this.commentManager.currentCommitIdx, {
        line: comment.line,
        body: comment.body,
        type: comment.type,
        editComment: comment,
        focus: true,
      });
      this.refreshCommitDraft();
    };
    del.onclick = () => this.commentManager.removeComment(index);
    box.append(meta, body, el('div', { className: 'stacked-comment-actions-row' }, [edit, del]));
    return box;
  }

  loadCommitView() {
    this.resetFileView();
    this.currentFileIsCommit = true;
    const container = document.getElementById('editor-container');
    if (!container) {
      return;
    }
    container.style.display = 'none';
    const stackedContainer = document.getElementById('stacked-container');
    if (stackedContainer) {
      stackedContainer.style.display = 'none';
    }
    if (!this._commitViewEl) {
      const host = document.getElementById('diff-pane');
      if (!host) {
        return;
      }
      const viewEl = el('div', { className: 'commit-view' });
      host.appendChild(viewEl);
      this._commitViewEl = viewEl;
    }
    const viewEl = this._commitViewEl;
    clearEl(viewEl);
    viewEl.style.display = '';

    viewEl.appendChild(el('div', { className: 'commit-view-empty', text: 'No changed files.' }));
    this.renderFileList();
  }
}
