import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const fixture = path.join(process.cwd(), 'tests/fixtures/smoke.sqlite');

test('updates and downloads an isolated SQLite copy', async ({ page }) => {
  const original = await readFile(fixture);
  await page.goto('/');
  const input = page.locator('input[type="file"]');
  await input.setInputFiles(fixture);
  await page.locator('.db-pill').click();
  await page.getByRole('button', { name: 'Edit a copy' }).click();
  const run = async (sql: string) => {
    await page.getByLabel('SQL query').fill(sql);
    await page.getByRole('button', { name: 'Run query' }).click();
  };
  await run("WITH x AS (SELECT 'edited') UPDATE users SET email = (SELECT * FROM x) WHERE id = 1;");
  await expect(page.locator('.query-status')).toContainText('1 row updated');
  await run("UPDATE notes SET body = hex(zeroblob(32000)) RETURNING length(body) AS size;");
  await expect(page.locator('.result-panel')).toContainText('64000');
  await run('UPDATE notes SET user_id = -1;');
  await expect(page.locator('.query-status')).toContainText('constraint');
  await run('UPDATE users SET email = NULL; SELECT 1;');
  await expect(page.locator('.query-status')).toContainText('one statement');
  await run('WITH x AS (SELECT 1) DELETE FROM users;');
  await expect(page.locator('.query-status')).toContainText('UPDATE');
  await page.locator('.db-pill').click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download SQLite copy' }).click();
  const download = await pending;
  expect((await readFile((await download.path())!)).length).toBeGreaterThan(original.length);
  expect(download.suggestedFilename()).toBe('smoke-copy.sqlite');
  await input.setInputFiles({ name: download.suggestedFilename(), mimeType: 'application/vnd.sqlite3', buffer: await readFile((await download.path())!) });
  await run('SELECT email FROM users WHERE id = 1;');
  await expect(page.locator('.result-panel')).toContainText('edited');
  await input.setInputFiles(fixture);
  await run('SELECT email FROM users WHERE id = 1;');
  await expect(page.locator('.result-panel')).toContainText('ada@example.test');
  expect(await readFile(fixture)).toEqual(original);
});
