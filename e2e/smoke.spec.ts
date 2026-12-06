import { test, expect, type Page } from '@playwright/test';

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  return errors;
}

test('map renders zones and navigation', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('./');
  await expect(page.getByRole('heading', { name: /Backend Dojo/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Банк гонок/ }).first()).toBeVisible();
  await page.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name: /План/ }).click();
  await expect(page.getByRole('heading', { name: 'План на 4 недели' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('bank: manual lost update earns the dupe star, model checker finds no violation with FOR UPDATE', async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto('./#/zone/bank');
  const t1 = page.getByRole('button', { name: 'Шаг T1' });
  const t2 = page.getByRole('button', { name: 'Шаг T2' });
  for (let i = 0; i < 4; i++) await t1.click();
  for (let i = 0; i < 4; i++) await t2.click();
  for (let i = 0; i < 4; i++) await t1.click();
  for (let i = 0; i < 4; i++) await t2.click();
  await expect(page.getByText('Инвариант нарушен.')).toBeVisible();
  await expect(page.getByText('Испытание пройдено').first()).toBeVisible();

  await page.getByLabel('Стратегия обработчика перевода').selectOption('forUpdateSorted');
  await page.getByRole('button', { name: 'Проверить все чередования' }).click();
  await expect(page.getByText(/нарушений данных: 0 · deadlock: 0/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('dojo: answer a card and grade it', async ({ page }) => {
  await page.goto('./#/dojo');
  await page.getByRole('button', { name: 'Сразу ответ' }).click();
  await expect(page.getByRole('heading', { name: 'Модельный ответ' })).toBeVisible();
  await page.getByRole('button', { name: /Хорошо/ }).click();
  await expect(page.getByText(/карточка 2 из/)).toBeVisible();
});

test('progress survives reload', async ({ page }) => {
  await page.goto('./#/plan');
  await page.getByRole('button', { name: 'Начать план сегодня' }).click();
  await page.locator('#w1d1').check();
  await page.reload();
  await expect(page.locator('#w1d1')).toBeChecked();
});
