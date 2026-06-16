import { test, expect } from '@playwright/test';

function seoulDate(offsetDays: number) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  const shifted = new Date(Date.UTC(year, month - 1, day + offsetDays, 12));
  const shiftedParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  const shiftedYear = shiftedParts.find((part) => part.type === 'year')?.value ?? '';
  const shiftedMonth = shiftedParts.find((part) => part.type === 'month')?.value ?? '';
  const shiftedDay = shiftedParts.find((part) => part.type === 'day')?.value ?? '';
  return `${shiftedYear}-${shiftedMonth}-${shiftedDay}`;
}

test.describe('AI inventory panel', () => {
  test('shows backend provider state and model catalog in settings', async ({ page }) => {
    await page.goto('/dashboard');

    const chatPanel = page.locator('aside[aria-label="채팅 패널"]');
    await expect(chatPanel.getByText('AI 질의')).toBeVisible();
    await expect(chatPanel.getByText('OpenRouter', { exact: true })).toBeVisible();
    await expect(
      chatPanel.getByText(/openai\/gpt-oss-20b:free|openrouter\/free|liquid\/lfm-2\.5-1\.2b-instruct:free/),
    ).toBeVisible();
    await expect(chatPanel.getByText(/API (키 필요|연결됨)/)).toBeVisible();
    await expect(chatPanel.getByPlaceholder('대화 내용 검색')).toBeVisible();
    await expect(chatPanel.getByText('빠른 실행')).toHaveCount(0);

    await chatPanel.getByRole('button', { name: '채팅 메뉴' }).click();
    await page.getByRole('button', { name: '설정', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'AI 설정' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '모델 연결' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /OpenRouter/ })).toContainText('4 models');
    await expect(dialog.getByRole('button', { name: /ChatGPT \/ OpenAI/ })).toContainText('3 models');
    await expect(dialog.getByRole('button', { name: /Claude \/ Anthropic/ })).toContainText('3 models');
    await expect(dialog.getByRole('button', { name: /Gemini \/ Google/ })).toContainText('3 models');
    await expect(dialog.locator('select').first()).toHaveValue('openrouter');
    await expect(dialog.locator('select').nth(1)).toHaveValue(
      /openai\/gpt-oss-20b:free|openrouter\/free|liquid\/lfm-2\.5-1\.2b-instruct:free/,
    );
    await expect(dialog.getByPlaceholder(/API 키 입력|저장된 키 유지/)).toBeVisible();
  });

  test('slash quick search returns seeded inventory data from the AI panel', async ({ page }) => {
    await page.goto('/dashboard');

    const chatPanel = page.locator('aside[aria-label="채팅 패널"]');
    await chatPanel
      .getByPlaceholder('재고 내용을 질문하세요 ( / 명령어 사용 가능)')
      .fill('/search AA03340001110/AAS1000001987');
    await chatPanel.getByPlaceholder('재고 내용을 질문하세요 ( / 명령어 사용 가능)').press('Enter');

    await expect(chatPanel.getByText('E2E slash-code material')).toBeVisible();
    await chatPanel.locator('button', { hasText: 'E2E slash-code material' }).click();

    await expect(page).toHaveURL(/\/stock\/current\?q=AA03340001110%2FAAS1000001987$/);
    await expect(page.getByRole('heading', { name: '현재 재고 조회' })).toBeVisible();
  });

  test('answers yesterday inbound inventory questions from the inventory ledger API', async ({ page }) => {
    const yesterday = seoulDate(-1);
    await page.goto('/dashboard');

    const chatPanel = page.locator('aside[aria-label="채팅 패널"]');
    const aiResponse = page.waitForResponse(
      (response) => response.url().includes('/api/ai/chat') && response.status() === 200,
    );

    await chatPanel.getByPlaceholder('재고 내용을 질문하세요 ( / 명령어 사용 가능)').fill('어제 들어온 재고가 몇 개야?');
    await chatPanel.getByRole('button', { name: '메시지 전송' }).click();
    await aiResponse;

    await expect(chatPanel.locator('[data-message-role="assistant"]').last()).toContainText(/0|없/);
    await expect(chatPanel.getByText(/근거:/).last()).toBeVisible();
    await chatPanel.getByText(/근거:/).last().click();
    await chatPanel.getByRole('button', { name: /입고 원장 열기/ }).first().click();
    await expect(page).toHaveURL(new RegExp(`/stock/ledger.*type=IN.*from=${yesterday}.*to=${yesterday}`));
  });

  test('answers monthly margin questions with dashboard guidance', async ({ page }) => {
    await page.goto('/dashboard');

    const chatPanel = page.locator('aside[aria-label="채팅 패널"]');
    const aiResponse = page.waitForResponse(
      (response) => response.url().includes('/api/ai/chat') && response.status() === 200,
    );

    await chatPanel.getByPlaceholder('재고 내용을 질문하세요 ( / 명령어 사용 가능)').fill('이번달 마진이 얼마야?');
    await chatPanel.getByRole('button', { name: '메시지 전송' }).click();
    await aiResponse;

    const assistantMessage = chatPanel.locator('[data-message-role="assistant"]').last();
    await expect(assistantMessage).toContainText('이번달 마진은');
    await expect(assistantMessage).toContainText('3,328,250');
    await expect(chatPanel.getByText(/근거:/).last()).toBeVisible();
    await chatPanel.getByText(/근거:/).last().click();
    await expect(chatPanel.getByRole('button', { name: /대시보드 열기/ }).first()).toBeVisible();
  });

  test('answers zero-stock questions separately from low-stock inventory', async ({ page }) => {
    await page.goto('/dashboard');

    const chatPanel = page.locator('aside[aria-label="채팅 패널"]');
    const aiResponse = page.waitForResponse(
      (response) => response.url().includes('/api/ai/chat') && response.status() === 200,
    );

    await chatPanel.getByPlaceholder('재고 내용을 질문하세요 ( / 명령어 사용 가능)').fill('재고 없는건 어떤 항목이야?');
    await chatPanel.getByRole('button', { name: '메시지 전송' }).click();
    await aiResponse;

    const assistantMessage = chatPanel.locator('[data-message-role="assistant"]').last();
    await expect(assistantMessage).toContainText('AA03340001110/AAS1000001987');
    await expect(assistantMessage).not.toContainText('STK-BLT-021');
    await expect(chatPanel.getByText(/근거:/).last()).toBeVisible();
    await chatPanel.getByText(/근거:/).last().click();
    await chatPanel.getByRole('button', { name: /재고 없음 열기/ }).first().click();
    await expect(page).toHaveURL(/\/stock\/current\?scope=ZERO/);
  });
});
