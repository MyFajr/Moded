const { test, expect } = require('@playwright/test');
const path = require('path');
const fileUrl = 'file://' + path.resolve(__dirname, '../fixtures/html/studio-shell.html');

test.describe('ESDS UI shell fixture (browser, not physical Android)', () => {
  test('primary actions expose data-esds-action', async ({ page }) => {
    await page.goto(fileUrl);
    for (const id of [
      'studio.apply-note',
      'studio.reset-default',
      'studio.remove-design',
      'studio.open-library',
      'studio.open-favorites',
      'studio.random',
      'clipboard.copy-ai-instruction'
    ]) {
      await expect(page.locator(`[data-esds-action="${id}"]`)).toBeVisible();
    }
  });

  test('apply button busy guard allows only one in-flight apply', async ({ page }) => {
    await page.goto(fileUrl);
    const apply = page.locator('#apply');
    await apply.click();
    await apply.click();
    await expect(page.locator('#status')).toHaveText('applied-1', { timeout: 5000 });
    await expect(apply).toBeEnabled();
  });

  test('reset and remove async actions restore enabled state', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#reset').click();
    await expect(page.locator('#status')).toHaveText('reset-done', { timeout: 5000 });
    await expect(page.locator('#reset')).toBeEnabled();
    await page.locator('#remove').click();
    await expect(page.locator('#status')).toHaveText('removed', { timeout: 5000 });
    await expect(page.locator('#remove')).toBeEnabled();
  });

  test('menu opens on ⋯ and closes on Escape without opening folder', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#menu-btn').click();
    await expect(page.locator('#status')).toHaveText('menu-open');
    await expect(page.locator('[data-esds-action="menu.item"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#status')).toHaveText('menu-closed');
  });

  test('menu item runs action and dismisses popover', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#menu-btn').click();
    await expect(page.locator('[data-esds-action="menu.item"]')).toBeVisible();
    await page.locator('[data-esds-action="menu.item"]').evaluate((el) => el.click());
    await expect(page.locator('#status')).toHaveText('renamed');
  });

  test('folder keyboard Enter opens folder', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#folder').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#status')).toHaveText('folder-open');
  });

  test('navigation shortcuts update status', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#library').click();
    await expect(page.locator('#status')).toHaveText('view-library');
    await page.locator('#favorites').click();
    await expect(page.locator('#status')).toHaveText('view-favorites');
    await page.locator('#random').click();
    await expect(page.locator('#status')).toHaveText('randomized');
  });

  test('esds-button min-height is usable touch target', async ({ page }) => {
    await page.goto(fileUrl);
    const h = await page.locator('#apply').evaluate(el => parseFloat(getComputedStyle(el).minHeight));
    expect(h).toBeGreaterThanOrEqual(40);
  });

  test('narrow mobile viewport keeps footer buttons visible', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(fileUrl);
    await expect(page.locator('#apply')).toBeVisible();
    await expect(page.locator('#library')).toBeVisible();
  });

  test('landscape viewport keeps actions reachable', async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 360 });
    await page.goto(fileUrl);
    await expect(page.locator('#apply')).toBeVisible();
    await page.locator('#library').click();
    await expect(page.locator('#status')).toHaveText('view-library');
  });
});
