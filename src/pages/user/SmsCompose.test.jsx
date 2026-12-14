// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import SmsCompose from './SmsCompose';

vi.mock('../../utils/apiClient', () => ({
  default: {
    defaults: { baseURL: '' },
    get: vi.fn(async (url) => {
      if (url === '/composition/drafts/active/sms') {
        return {
          data: {
            draft: {
              updatedAt: new Date().toISOString(),
              data: { numbers: '+15551234567', message: 'Keep my SMS', savedAt: Date.now() },
            },
          },
        };
      }
      if (url === '/composition/sending-jobs') return { data: { jobs: [] } };
      if (url === '/sms/placeholders') return { data: { success: true, placeholders: {} } };
      if (url === '/sms/logs') return { data: { logs: [], pagination: {} } };
      if (url === '/api/auth/profile') return { data: { user: { _id: 'user-1' } } };
      return { data: {} };
    }),
    put: vi.fn().mockResolvedValue({ data: {} }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    delete: vi.fn().mockResolvedValue({ data: {} }),
  },
}));

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({
    on: vi.fn(),
    emit: vi.fn(),
    connect: vi.fn(),
    removeAllListeners: vi.fn(),
    disconnect: vi.fn(),
  })),
}));
vi.mock('../../utils/ipHelper', () => ({ getPublicIP: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('SmsCompose draft persistence', () => {
  it('restores recipient and message data and flushes it when navigating away', async () => {
    localStorage.clear();
    vi.stubGlobal('React', React);
    const view = render(createElement(SmsCompose));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/Enter phone numbers/).value).toBe('+15551234567');
      expect(screen.getByPlaceholderText('Plain text only').value).toBe('Keep my SMS');
    });

    view.unmount();
    await waitFor(() => {
      expect(axios.put).toHaveBeenCalledWith(
        '/composition/drafts/active/sms',
        expect.objectContaining({
          data: expect.objectContaining({ numbers: '+15551234567', message: 'Keep my SMS' }),
        }),
      );
    });
  });

  it('deletes the active draft only after the user confirms Clear', async () => {
    localStorage.clear();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.stubGlobal('React', React);
    render(createElement(SmsCompose));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/Enter phone numbers/).value).toBe('+15551234567');
      expect(screen.getByPlaceholderText('Plain text only').value).toBe('Keep my SMS');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Clear', exact: true }));

    await waitFor(() => expect(axios.delete).toHaveBeenCalledWith('/composition/drafts/active/sms'));
    expect(screen.getByPlaceholderText(/Enter phone numbers/).value).toBe('');
    expect(screen.getByPlaceholderText('Plain text only').value).toBe('');
  });

  it('writes the latest SMS edit to local storage before the next navigation event', async () => {
    localStorage.clear();
    vi.stubGlobal('React', React);
    render(createElement(SmsCompose));

    await waitFor(() => expect(screen.getByPlaceholderText('Plain text only').value).toBe('Keep my SMS'));
    fireEvent.change(screen.getByPlaceholderText('Plain text only'), {
      target: { value: 'Latest unsent SMS' },
    });

    const savedDraft = JSON.parse(localStorage.getItem('inboxguaranteed-sms-draft'));
    expect(savedDraft.message).toBe('Latest unsent SMS');
  });
});
