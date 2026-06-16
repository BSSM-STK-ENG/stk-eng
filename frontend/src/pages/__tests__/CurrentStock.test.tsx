import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMaterials } from '../../api/queries';
import CurrentStock from '../CurrentStock';

vi.mock('../../api/queries', () => ({
  queryKeys: {
    materials: ['materials'],
  },
  useMaterials: vi.fn(),
}));

const mockedUseMaterials = vi.mocked(useMaterials);

function renderCurrentStock() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <CurrentStock />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CurrentStock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedUseMaterials.mockReturnValue({
      data: [
        {
          materialCode: 'MAT-001',
          materialName: 'Hex Bolt',
          description: 'M8 bolt',
          location: 'A-01',
          safeStockQty: 5,
          currentStockQty: 12,
          imageUrl: 'https://example.com/bolt.png',
        },
      ],
      isLoading: false,
    } as ReturnType<typeof useMaterials>);
  });

  it('opens the material photo modal when clicking a table list item', async () => {
    const user = userEvent.setup();
    renderCurrentStock();

    await user.click(screen.getByRole('button', { name: 'Hex Bolt 목록에서 사진 보기' }));

    expect(screen.getByRole('dialog', { name: 'Hex Bolt 사진' })).toBeInTheDocument();
    expect(screen.getByAltText('Hex Bolt')).toHaveAttribute('src', 'https://example.com/bolt.png');
    expect(screen.getByText('현재재고')).toBeInTheDocument();
    expect(screen.getByText('12개')).toBeInTheDocument();
  });

  it('does not open the photo modal when clicking the location edit action', async () => {
    const user = userEvent.setup();
    renderCurrentStock();

    await user.click(screen.getByRole('button', { name: '위치 수정' }));

    expect(screen.queryByRole('dialog', { name: 'Hex Bolt 사진' })).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('위치를 입력하세요')).toBeInTheDocument();
  });

  it('opens the material photo modal when clicking a grid list item', async () => {
    const user = userEvent.setup();
    renderCurrentStock();

    await user.click(screen.getByRole('button', { name: '썸네일' }));
    await user.click(screen.getByRole('button', { name: 'Hex Bolt 목록에서 사진 보기' }));

    expect(screen.getByRole('dialog', { name: 'Hex Bolt 사진' })).toBeInTheDocument();
  });
});
