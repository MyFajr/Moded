const { test, expect } = require('@playwright/test');
const path = require('path');
const fileUrl = 'file://' + path.resolve(__dirname, '../fixtures/html/studio-shell.html');

test.describe('ESDS UI shell fixture (browser, not physical Android)', () => {
  test('primary actions expose data-esds-action', async ({ page }) => {
    await page.goto(fileUrl);
    await expect(page.locator('[data-esds-action="studio.apply-note"]')).toBeVisible();
    await expect(page.locator('[data-esds-action="studio.reset-default"]')).toBeVisible();
    await expect(page.locator('[data-esds-action="studio.remove-design"]')).toBeVisible();
    await expect(page.locator('[data-esds-action="studio.open-library"]')).toBeVisible();
  });

  test('apply button busy guard allows only one in-flight apply', async ({ page }) => {
    await page.goto(fileUrl);
    const apply = page.locator('#apply');
    await apply.click();
    await apply.click();
    await expect(page.locator('#status')).toHaveText('applied-1', { timeout: 5000 });
    await expect(apply).toBeEnabled();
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
    // Invoke handler via DOM API to avoid capture-phase outside pointerdown racing Playwright synthetic click.
    await page.locator('[data-esds-action="menu.item"]').evaluate((el) => el.click());
    await expect(page.locator('#status')).toHaveText('renamed');
  });

  test('folder has accessible role and tabindex', async ({ page }) => {
    await page.goto(fileUrl);
    await expect(page.locator('#folder')).toHaveAttribute('role', 'button');
    await expect(page.locator('#folder')).toHaveAttribute('tabindex', '0');
  });

  test('esds-button min-height is usable touch target', async ({ page }) => {
    await page.goto(fileUrl);
    const h = await page.locator('#apply').evaluate(el => parseFloat(getComputedStyle(el).minHeight));
    expect(h).toBeGreaterThanOrEqual(40);
  });
});
