// @vitest-environment jsdom

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import toast from 'react-hot-toast';
import GlobalAdminLogin from './GlobalAdminLogin';

vi.mock('../../utils/apiClient', () => ({
  default: {
    post: vi.fn(),
  },
}));

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('GlobalAdminLogin', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
  });

  it('does not prefill a stale hard-coded administrator email', () => {
    render(<GlobalAdminLogin onLogin={vi.fn()} />);

    expect(screen.getByLabelText('Admin Email').value).toBe('');
  });

  it('submits the configured email and password to the API route', async () => {
    axios.post.mockResolvedValue({ data: { token: 'test-admin-token' } });
    const onLogin = vi.fn();
    render(<GlobalAdminLogin onLogin={onLogin} />);

    fireEvent.change(screen.getByLabelText('Admin Email'), {
      target: { value: '  admin@example.test  ' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'test-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Access Admin Panel' }));

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith('/api/global-admin/login', {
        email: 'admin@example.test',
        password: 'test-password',
      });
    });
    expect(onLogin).toHaveBeenCalledWith('test-admin-token');
    expect(toast.success).toHaveBeenCalledWith('Global admin login successful!');
  });
});
