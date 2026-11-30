const { test, expect } = require('@playwright/test');
const path = require('path');
const fileUrl = 'file://' + path.resolve(__dirname, '../fixtures/html/library-catalog.html');

test.describe('Library catalog fixture (not physical Android)', () => {
  test('tabs and create category controls are present', async ({ page }) => {
    await page.goto(fileUrl);
    await expect(page.locator('[data-esds-action="library.tab.palettes"]')).toBeVisible();
    await expect(page.locator('[data-esds-action="library.tab.backgrounds"]')).toBeVisible();
    await expect(page.locator('[data-esds-action="category.create"]')).toBeVisible();
  });

  test('search clears selection and can show empty state', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#bulk-toggle').click();
    await page.locator('#select-all').click();
    await expect(page.locator('#status')).toHaveText('selected-3');
    await page.locator('#search').fill('zzzz-no-match');
    await expect(page.locator('#status')).toHaveText('empty');
    await expect(page.locator('#bulk-count')).toHaveText('Выбрано: 0');
  });

  test('bulk delete removes only selected visible items', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#bulk-toggle').click();
    await page.locator('#search').fill('Ocean');
    await page.locator('.card', { hasText: 'Ocean' }).click();
    await page.locator('#bulk-delete').click();
    await expect(page.locator('#status')).toHaveText('deleted-1');
    await page.locator('#search').fill('');
    await expect(page.locator('.card', { hasText: 'Ocean' })).toHaveCount(0);
    await expect(page.locator('.card', { hasText: 'Sunset' })).toHaveCount(1);
  });

  test('protected category menu item is disabled', async ({ page }) => {
    await page.goto(fileUrl);
    const menus = page.locator('[data-esds-action="category.menu.open"]');
    await menus.nth(2).click(); // Стандарт
    await expect(page.locator('#status')).toHaveText('menu-open');
    await expect(page.locator('[data-esds-action="menu.item"]')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.locator('#status')).toHaveText('menu-closed');
  });

  test('rename works for non-protected category', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('[data-esds-action="category.menu.open"]').first().click();
    await page.locator('[data-esds-action="menu.item"]').evaluate(el => el.click());
    await expect(page.locator('#status')).toHaveText('rename-work');
  });

  test('tab switch updates status', async ({ page }) => {
    await page.goto(fileUrl);
    await page.locator('#tab-b').click();
    await expect(page.locator('#status')).toHaveText('tab-backgrounds');
  });
});
