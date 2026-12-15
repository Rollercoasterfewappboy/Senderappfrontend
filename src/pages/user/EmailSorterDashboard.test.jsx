// @vitest-environment jsdom

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import EmailSorterDashboard from './EmailSorterDashboard';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    defaults: {
      baseURL: 'https://senderappbackend.onrender.com',
      headers: { common: { Authorization: 'Bearer test-token-value' } },
    },
  },
}));

const job = {
  _id: '0123456789abcdef01234567',
  filename: 'contacts.csv',
  status: 'Completed',
  imported: 2,
  duplicatesRemoved: 0,
  total: 2,
  processed: 2,
  classified: 2,
  providerCounts: { Gmail: 1, Yahoo: 1 },
};

function configureApi() {
  axios.get.mockImplementation((url) => {
    if (url === '/sorter/license') return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
    if (url === '/sorter/providers') return Promise.resolve({ data: { providers: [
      { name: 'Gmail', category: 'Consumer mailbox provider' },
      { name: 'Yahoo', category: 'Consumer mailbox provider' },
    ] } });
    if (url === '/sorter/jobs') return Promise.resolve({ data: { jobs: [job] } });
    if (url === `/sorter/jobs/${job._id}`) return Promise.resolve({ data: { job } });
    if (url === `/sorter/jobs/${job._id}/providers`) return Promise.resolve({ data: { providers: [
      { name: 'Gmail', category: 'Consumer mailbox provider', count: 1 },
      { name: 'Yahoo', category: 'Consumer mailbox provider', count: 1 },
    ] } });
    if (url.includes('/results?')) return Promise.resolve({ data: { results: [], pagination: { page: 1, total: 0, totalPages: 0 } } });
    return Promise.reject(new Error(`Unexpected GET ${url}`));
  });
}

describe('EmailSorterDashboard provider management', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
    configureApi();
  });

  it('reloads the authoritative Pro job without starting, pausing, or cancelling it', async () => {
    render(<EmailSorterDashboard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reload Email Sorter Pro' }));

    expect(await screen.findByText(/refreshed from the latest saved task/i)).toBeTruthy();
    expect(axios.get).toHaveBeenCalledWith(`/sorter/jobs/${job._id}`);
    expect(axios.get).toHaveBeenCalledWith(`/sorter/jobs/${job._id}/providers`);
    expect(axios.post).not.toHaveBeenCalled();
    expect(screen.getByText('Gmail')).toBeTruthy();
  });

  it('reloads the open provider records without restarting the saved task', async () => {
    render(<EmailSorterDashboard />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open List' }))[0]);
    expect(await screen.findByText(/Gmail results/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reload Email Sorter Pro' }));

    expect(await screen.findByText(/refreshed from the latest saved task/i)).toBeTruthy();
    expect(axios.get).toHaveBeenCalledWith(expect.stringMatching(/\/sorter\/jobs\/.*\/results\?/));
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each(['csv', 'txt'])('exports every non-empty provider as email-only %s into one selected folder', async (format) => {
    const savedFiles = [];
    const directoryHandle = {
      name: 'Sorted Emails',
      getFileHandle: vi.fn(async (name) => ({
        createWritable: async () => ({
          write: async (bytes) => savedFiles.push({ name, content: new TextDecoder().decode(bytes) }),
          close: vi.fn(),
          abort: vi.fn(),
        }),
      })),
    };
    Object.defineProperty(window, 'showDirectoryPicker', {
      configurable: true,
      value: vi.fn(async () => directoryHandle),
    });
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const provider = new URL(url).searchParams.get('provider');
      const address = provider === 'Gmail' ? 'alice@gmail.com\r\n' : 'bob@yahoo.com\r\n';
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(address));
          controller.close();
        },
      });
      return { ok: true, status: 200, body: stream };
    }));

    render(<EmailSorterDashboard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save List' }));
    const formatLabel = format === 'csv' ? /Export all provider lists as CSV/ : /Export all provider lists as TXT/;
    fireEvent.click(screen.getByRole('radio', { name: formatLabel }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Folder & Export' }));

    await waitFor(() => expect(savedFiles).toHaveLength(2));
    expect(savedFiles).toEqual([
      { name: `Gmail.${format}`, content: 'alice@gmail.com\r\n' },
      { name: `Yahoo.${format}`, content: 'bob@yahoo.com\r\n' },
    ]);
    expect(screen.getByText(/2 provider file\(s\), 2 unique email address\(es\)/i)).toBeTruthy();
    expect(window.showDirectoryPicker).toHaveBeenCalledTimes(1);
  });
});
