import { test, expect } from '@playwright/test';
import { createServer } from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isolateConfig } from '../test-config';
import { lrvEnv, startLrv, type LrvServer } from '../lrv-server';

test('Finish prints remaining comments and published URLs to stdout and exits', async ({
  page,
}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lrv-publish-stdout-'));
  const calls: string[] = [];
  const inlineBodies: string[] = [];
  const generalComments: string[] = [];
  const replies: Record<string, string>[] = [];
  let base = '';
  const conduit = createServer((request, response) => {
    const method = request.url?.split('/').pop() ?? '';
    calls.push(method);
    const results: Record<string, unknown> = {
      'user.whoami': { phid: 'PHID-USER-reviewer', userName: 'reviewer' },
      'differential.revision.search': {
        data: [
          {
            id: 123,
            phid: 'PHID-DREV-123',
            fields: {
              title: 'Revision',
              uri: `${base}/D123`,
              diffPHID: 'PHID-DIFF-1',
              authorPHID: 'PHID-USER-author',
            },
          },
        ],
      },
      'differential.diff.search': { data: [{ id: 1, phid: 'PHID-DIFF-1' }] },
      'differential.querydiffs': {
        '1': {
          changes: [
            {
              currentPath: 'a.txt',
              type: '2',
              hunks: [{ corpus: '-old\n+new\n' }],
            },
          ],
        },
      },
      'transaction.search': { data: [] },
      'differential.revision.edit': {},
    };
    let body = '';
    request.on('data', (data: Buffer) => {
      body += data.toString();
    });
    request.on('end', () => {
      if (method === 'differential.revision.edit') {
        const params = new URLSearchParams(body);
        for (const [key, value] of params) {
          if (key.endsWith('[type]') && value === 'comment') {
            generalComments.push(params.get(key.replace('[type]', '[value]'))!);
          }
          const content = key.match(/^(transactions\[\d+\]\[value\])\[content\]$/);
          if (content) {
            inlineBodies.push(value);
            const parent = params.get(`${content[1]}[replyToCommentPHID]`);
            if (parent) {
              replies.push({ content: value, parent });
            }
          }
        }
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({ error_code: null, error_info: null, result: results[method] ?? {} }),
      );
    });
  });
  let server: LrvServer | undefined;
  try {
    await new Promise<void>((resolve) => conduit.listen(0, '127.0.0.1', resolve));
    const address = conduit.address();
    if (!address || typeof address === 'string') {
      throw new Error('No mock server address');
    }
    base = `http://127.0.0.1:${address.port}`;
    fs.writeFileSync(
      path.join(root, 'review.diff'),
      'diff --git a/a.txt b/a.txt\nindex 3367afdbbf..3e757656cf 100644\n--- a/a.txt\n+++ b/a.txt\n' +
        '@@ -1 +1 @@\n-old\n+new\n',
    );
    fs.writeFileSync(
      path.join(root, 'notes.json'),
      JSON.stringify([
        {
          id: 'address',
          origin: 'host',
          file: 'a.txt',
          line: 1,
          side: 'new',
          body: 'Fix this',
          author: 'Reviewer',
        },
        {
          id: 'host-overall',
          origin: 'host',
          file: '(commit)',
          line: 1,
          side: 'new',
          body: 'Host general comment',
          read_only: true,
        },
        { id: 'agent', type: 'major', file: 'a.txt', line: 1, side: 'new', body: 'Agent finding' },
      ]),
    );
    server = await startLrv(
      ['--file', 'review.diff', '--phab-revision', 'D123', '--review-notes-file', 'notes.json'],
      {
        cwd: root,
        env: lrvEnv(root, { PHABRICATOR_BASE_URL: base, PHABRICATOR_API_KEY: 'test-token' }),
      },
    );
    await isolateConfig(page);
    await page.goto(server.url);
    await expect(page.locator('#publish-commit')).toHaveText('Publish');
    await page.evaluate(() => {
      window.__APP!.commentManager.addComment({
        file: 'a.txt',
        line: 1,
        side: 'new',
        type: 'nit',
        body: 'Publish this',
      });
      window.__APP!.commentManager.addComment({
        file: 'a.txt',
        line: 1,
        side: 'new',
        body: '+1',
        in_reply_to: { id: 'PHID-XCMT-parent', origin: 'host', body: 'Fix this' },
      });
      const manager = window.__APP!.reviewNoteManager;
      manager.getNotes().forEach((note) =>
        manager.updateNote(note, {
          disposition: 'accepted',
          ...(note.id === 'agent' ? { accepted_body: 'Edited agent finding' } : {}),
        }),
      );
    });
    await page.locator('#comments-toggle').click();
    await expect(page.locator('#comments-overall .review-note-body')).toHaveText(
      'Host general comment',
    );
    await page.getByRole('button', { name: 'Write an overall comment' }).click();
    await page.locator('#comments-overall textarea').fill('Revision overall');
    await page.locator('#comments-overall textarea').press('ControlOrMeta+Enter');
    await page.evaluate(() =>
      window.__APP!.commentManager.addComment({
        file: '(commit)',
        line: 2,
        side: 'new',
        body: 'Message line comment',
      }),
    );
    await page.locator('#publish-commit').click();
    await expect(page.locator('.publish-panel .comment-type')).toHaveCount(0);
    await page.locator('.publish-panel .submit-summary-input').fill('Publish overall');
    await page.locator('.publish-revision').click();
    await expect(page.locator('#publish-commit')).toHaveText('Published ✓');
    expect(calls.filter((method) => method === 'differential.revision.edit')).toHaveLength(1);
    expect(inlineBodies).toEqual(
      expect.arrayContaining(['**NIT**\n\nPublish this', '**MAJOR**\n\nEdited agent finding']),
    );
    expect(inlineBodies).not.toContain('Agent finding');
    expect(generalComments).toEqual([
      'Revision overall\n\nMessage line comment\n\nPublish overall',
    ]);
    expect(replies).toEqual([{ content: '+1', parent: 'PHID-XCMT-parent' }]);
    await page.getByRole('button', { name: 'Write an overall comment' }).click();
    await page.locator('#comments-overall textarea').fill('Finish overall');
    await page.locator('#comments-overall textarea').press('ControlOrMeta+Enter');
    await page.locator('#submit-review').click();
    await page.locator('.confirm-submit-btn').click();
    await expect.poll(() => server!.child.exitCode).toBe(0);
    const result = JSON.parse(server.stdout());
    expect(result.published).toEqual([`${base}/D123`]);
    // A stale accepted host note on someone else's revision is excluded from Finish.
    expect(result.comments).toEqual([
      expect.objectContaining({ file: '(commit)', line: 1, side: 'new', body: 'Finish overall' }),
    ]);
  } finally {
    await server?.stop();
    await new Promise<void>((resolve, reject) =>
      conduit.close((error) => (error ? reject(error) : resolve())),
    );
    fs.rmSync(root, { recursive: true, force: true });
  }
});
