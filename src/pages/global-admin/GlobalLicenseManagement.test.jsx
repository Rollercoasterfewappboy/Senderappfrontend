// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import GlobalLicenseManagement from './GlobalLicenseManagement';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

describe('GlobalLicenseManagement', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
    axios.get.mockImplementation((path) => Promise.resolve({
      data: path === '/api/global-admin/users'
        ? { users: [{ _id: 'user-id', email: 'user@example.test', firstName: 'Test', lastName: 'User', isActive: true }] }
        : { licenses: [] },
    }));
    axios.post.mockResolvedValue({
      data: { key: 'IGLOBAL-TEST-KEY', license: { _id: 'license-id' } },
    });
  });

  it('generates a Global License for the selected registered user', async () => {
    render(<GlobalLicenseManagement />);

    fireEvent.change(await screen.findByLabelText('Assign to registered user'), { target: { value: 'user-id' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Global License' }));

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith('/api/global-admin/global-licenses', { assignedTo: 'user-id' });
    });
    expect(await screen.findByText('IGLOBAL-TEST-KEY')).toBeTruthy();
  });
});
