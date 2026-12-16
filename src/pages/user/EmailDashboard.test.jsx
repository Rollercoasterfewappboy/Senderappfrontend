// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import EmailDashboard from './EmailDashboard';

const socketMocks = vi.hoisted(() => ({ handlers: {} }));

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    defaults: { baseURL: '' },
  },
}));

vi.mock('socket.io-client', () => ({
  io: () => {
    const socket = {
      on: vi.fn(),
      emit: vi.fn(),
      connect: vi.fn(),
      removeAllListeners: vi.fn(),
      disconnect: vi.fn(),
    };
    socket.on.mockImplementation((event, handler) => {
      socketMocks.handlers[event] = handler;
      return socket;
    });
    return socket;
  },
}));

vi.mock('./EmailCompose', () => ({ default: () => null }));
vi.mock('./EmailSettings', () => ({ default: () => null }));
vi.mock('../../utils/ipHelper', () => ({ getPublicIP: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

const sendingJobs = [
  { _id: 'email-job-2', channel: 'email', status: 'Completed', createdAt: '2026-01-02T00:00:00.000Z' },
  { _id: 'email-job-1', channel: 'email', status: 'Completed', createdAt: '2026-01-01T00:00:00.000Z' },
  { _id: 'sms-job', channel: 'sms', status: 'Completed', createdAt: '2026-01-03T00:00:00.000Z' },
];

const originalCreateObjectURL = window.URL.createObjectURL;
const originalRevokeObjectURL = window.URL.revokeObjectURL;

beforeEach(() => {
  axios.get.mockImplementation(async (url) => {
    if (url === '/composition/sending-jobs') return { data: { jobs: sendingJobs } };
    if (url === '/composition/sending-jobs/email-job-2/failed-recipients') {
      return { data: { recipients: ['two-failed@example.com'] } };
    }
    if (url === '/composition/sending-jobs/email-job-1/failed-recipients') {
      return { data: { recipients: ['one-failed@example.com'] } };
    }
    if (url === '/composition/sending-jobs/live-job/failed-recipients') {
      return { data: { recipients: [] } };
    }
    if (url === '/composition/sending-jobs/live-job') {
      return {
        data: {
          job: {
            _id: 'live-job',
            status: 'Processing',
            recipients: [{ recipient: 'live-failed@example.com', status: 'Failed' }],
          },
        },
      };
    }
    if (url.endsWith('/failed-recipients.txt')) return { data: 'two-failed@example.com\n' };
    if (url === '/api/auth/profile') return { data: { user: { id: 'user-1' } } };
    if (url === '/email/settings') return { data: { settings: { smtp: [] } } };
    if (url === '/email/logs' || url === '/email/smtp-logs') {
      return { data: { logs: [], pagination: { total: 0, page: 1, limit: 25, totalPages: 0 } } };
    }
    throw new Error(`Unexpected GET ${url}`);
  });
  axios.post.mockResolvedValue({ data: { success: true, recipients: [] } });
  axios.delete.mockResolvedValue({ data: {} });
  Object.defineProperty(window.URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:failed-recipients'),
  });
  Object.defineProperty(window.URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalCreateObjectURL) {
    Object.defineProperty(window.URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL });
  } else {
    delete window.URL.createObjectURL;
  }
  if (originalRevokeObjectURL) {
    Object.defineProperty(window.URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL });
  } else {
    delete window.URL.revokeObjectURL;
  }
  socketMocks.handlers = {};
});

describe('EmailDashboard failed recipient export', () => {
  it('restores a normalized active job and paginates recipient records', async () => {
    const activeJob = {
      _id: 'normalized-job',
      channel: 'email',
      status: 'Processing',
      recipientStorageVersion: 2,
      totalRecipients: 205,
      pendingCount: 205,
      createdAt: '2026-01-03T00:00:00.000Z',
    };
    axios.get.mockImplementation(async (url) => {
      if (url === '/composition/sending-jobs') return { data: { jobs: [activeJob] } };
      if (url === '/composition/sending-jobs/normalized-job') return { data: { job: activeJob } };
      if (url === '/composition/sending-jobs/normalized-job/failed-recipients') return { data: { recipients: [] } };
      if (url.startsWith('/composition/sending-jobs/normalized-job/recipients?')) {
        const page = Number(new URLSearchParams(url.split('?')[1]).get('page'));
        const index = (page - 1) * 100;
        return {
          data: {
            page,
            limit: 100,
            count: 205,
            totalPages: 3,
            recipients: Array.from({ length: Math.min(100, 205 - index) }, (_, offset) => ({
              recipient: `normalized${index + offset}@example.com`,
              status: 'Queued',
            })),
          },
        };
      }
      if (url === '/api/auth/profile') return { data: { user: { id: 'user-1' } } };
      if (url === '/email/settings') return { data: { settings: { smtp: [] } } };
      if (url === '/email/logs' || url === '/email/smtp-logs') {
        return { data: { logs: [], pagination: { total: 0, page: 1, limit: 25, totalPages: 0 } } };
      }
      throw new Error(`Unexpected GET ${url}`);
    });
    vi.stubGlobal('React', React);
    render(createElement(EmailDashboard));

    await waitFor(() => expect(axios.get).toHaveBeenCalledWith('/composition/sending-jobs/normalized-job'), { timeout: 10000 });
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith('/composition/sending-jobs/normalized-job/recipients?page=1&limit=100'), { timeout: 10000 });
    await waitFor(() => expect(screen.getByText('normalized0@example.com')).toBeTruthy(), { timeout: 10000 });
    expect(axios.get).toHaveBeenCalledWith('/composition/sending-jobs/normalized-job/recipients?page=1&limit=100');
    expect(screen.getByText(/205 total · Page 1 of 3/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next recipient page' }));
    await waitFor(() => expect(screen.getByText('normalized100@example.com')).toBeTruthy(), { timeout: 10000 });
    expect(axios.get).toHaveBeenCalledWith('/composition/sending-jobs/normalized-job/recipients?page=2&limit=100');
  });

  it('selects separate jobs, downloads TXT, and clears only after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const downloadClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('React', React);
    render(createElement(EmailDashboard));

    await waitFor(() => expect(screen.getByText('two-failed@example.com')).toBeTruthy());
    const jobSelector = screen.getByRole('combobox', { name: 'Failed recipients sending job' });
    expect(jobSelector.options).toHaveLength(2);
    expect(screen.queryByText('sms-job')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Download Failed TXT' }));
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith(
      '/composition/sending-jobs/email-job-2/failed-recipients.txt',
      { responseType: 'blob' },
    ));
    expect(downloadClick).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Clear Failed List' }));
    expect(window.confirm).toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();

    fireEvent.change(jobSelector, { target: { value: 'email-job-1' } });
    await waitFor(() => expect(screen.getByText('one-failed@example.com')).toBeTruthy());
    expect(screen.queryByText('two-failed@example.com')).toBeNull();

    window.confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear Failed List' }));
    await waitFor(() => expect(axios.post).toHaveBeenCalledWith(
      '/composition/sending-jobs/email-job-1/failed-recipients/clear',
    ));
  });

  it('adds final failures from live sending progress without a page refresh', async () => {
    vi.stubGlobal('React', React);
    render(createElement(EmailDashboard));
    await waitFor(() => expect(socketMocks.handlers['email-send-start']).toBeTruthy());

    await act(async () => {
      socketMocks.handlers['email-send-start']({
        jobId: 'live-job',
        total: 1,
        recipients: [{ recipient: 'live-failed@example.com', status: 'Processing' }],
      });
    });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Failed recipients sending job' }).value).toBe('live-job'));
    await waitFor(() => expect(screen.getByText(/0 final failed recipients\./)).toBeTruthy());

    await act(async () => {
      socketMocks.handlers['email-send-progress']({
        jobId: 'live-job',
        last: { email: 'live-failed@example.com', status: 'Failed' },
      });
    });
    await waitFor(() => expect(screen.getByText('live-failed@example.com')).toBeTruthy());
  });
});
