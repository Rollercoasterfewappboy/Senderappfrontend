// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import SorterLicenseManagement from './SorterLicenseManagement';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

describe('SorterLicenseManagement', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
    axios.get.mockImplementation((path) => Promise.resolve({
      data: path === '/api/global-admin/users'
        ? { users: [{ _id: 'user-id', email: 'user@example.test', firstName: 'Test', lastName: 'User', isActive: true }] }
        : { licenses: [] },
    }));
    axios.post.mockResolvedValue({ data: { key: 'SENDER-TEST-KEY', license: {} } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a lifetime Sender License for the selected registered user', async () => {
    render(<SorterLicenseManagement />);

    fireEvent.change(await screen.findByLabelText('Product'), { target: { value: 'SENDER_LICENSE' } });
    fireEvent.change(screen.getByLabelText('Assign to registered user'), { target: { value: 'user-id' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Lifetime License' }));

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith('/api/global-admin/sorter-licenses', {
        product: 'SENDER_LICENSE',
        assignedTo: 'user-id',
      });
    });
    expect(await screen.findByText('SENDER-TEST-KEY')).toBeTruthy();
  });
});
