// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import EmailCompose from './EmailCompose';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn().mockResolvedValue({ data: { draft: null } }),
    put: vi.fn().mockResolvedValue({ data: {} }),
    delete: vi.fn().mockResolvedValue({ data: {} }),
  },
}));

vi.mock('react-quill', () => ({ default: () => null }));
vi.mock('../../components/common/PlaceholderInsertModal', () => ({ default: () => null }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  axios.get.mockReset().mockResolvedValue({ data: { draft: null } });
  axios.put.mockReset().mockResolvedValue({ data: {} });
  axios.delete.mockReset().mockResolvedValue({ data: {} });
});

describe('EmailCompose', () => {
  it('renders without reading state before its initialization', () => {
    vi.stubGlobal('React', React);
    expect(() => render(createElement(EmailCompose))).not.toThrow();
    vi.unstubAllGlobals();
  });

  it('shows Continue only after the backend reports Paused', () => {
    vi.stubGlobal('React', React);
    render(createElement(EmailCompose, {
      activeJobId: 'job-1',
      activeJobState: 'Paused',
      onJobControl: vi.fn(),
    }));

    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('shows the cancellation confirmation only after the backend reports Cancelled', async () => {
    vi.stubGlobal('React', React);
    const view = render(createElement(EmailCompose, {
      activeJobId: 'job-2',
      activeJobState: 'Stopping',
      onJobControl: vi.fn(),
    }));
    const confirmation = 'This operation has stopped sending and this operation has been canceled.';

    expect(screen.queryByText(confirmation)).toBeNull();
    view.rerender(createElement(EmailCompose, {
      activeJobId: null,
      activeJobState: 'Cancelled',
      onJobControl: vi.fn(),
      activeJobSummary: { total: 3, successful: 1, failed: 0 },
    }));

    await waitFor(() => expect(screen.getByText(confirmation)).toBeTruthy());
    vi.unstubAllGlobals();
  });

  it('restores saved recipients and subject, and keeps the draft after sending completes', async () => {
    localStorage.clear();
    axios.get.mockImplementation(() => Promise.resolve({
      data: {
        draft: {
          updatedAt: new Date().toISOString(),
          data: {
            form: {
              to: 'recipient@example.com',
              bcc: 'copy@example.com',
              subject: 'Saved subject',
              body: '<p>Saved body</p>',
              attachments: [],
            },
            useHtml: true,
            useRawHtml: true,
            attachmentReferences: [],
            savedAt: Date.now(),
          },
        },
      },
    }));
    vi.stubGlobal('React', React);
    const view = render(createElement(EmailCompose, {
      activeJobId: 'job-3',
      activeJobState: 'Sending',
      activeJobSummary: { total: 1, successful: 1, failed: 0 },
      onJobControl: vi.fn(),
    }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText('recipient@example.com').value).toBe('recipient@example.com');
      expect(screen.getByPlaceholderText('Email subject').value).toBe('Saved subject');
    });
    view.rerender(createElement(EmailCompose, {
      activeJobId: null,
      activeJobState: 'Completed',
      activeJobSummary: { total: 1, successful: 1, failed: 0 },
      onJobControl: vi.fn(),
    }));

    await waitFor(() => expect(screen.getByText('Email sending completed.')).toBeTruthy());
    expect(axios.delete).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Email subject').value).toBe('Saved subject');
    vi.unstubAllGlobals();
  });

  it('deletes the active draft only after the user confirms Clear', async () => {
    localStorage.clear();
    axios.get.mockImplementation(() => Promise.resolve({
      data: {
        draft: {
          updatedAt: new Date().toISOString(),
          data: {
            form: { to: 'recipient@example.com', subject: 'Saved subject', attachments: [] },
            attachmentReferences: [],
            savedAt: Date.now(),
          },
        },
      },
    }));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.stubGlobal('React', React);
    render(createElement(EmailCompose));

    await waitFor(() => expect(screen.getByPlaceholderText('Email subject').value).toBe('Saved subject'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));

    await waitFor(() => expect(axios.delete).toHaveBeenCalledWith('/composition/drafts/active/email'));
    expect(screen.getByPlaceholderText('Email subject').value).toBe('');
    vi.unstubAllGlobals();
  });

  it('writes the latest email edit to local storage before the next navigation event', async () => {
    localStorage.clear();
    vi.stubGlobal('React', React);
    render(createElement(EmailCompose));

    await waitFor(() => expect(screen.getByPlaceholderText('Email subject')).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText('Email subject'), {
      target: { value: 'Latest unsent subject' },
    });

    const savedDraft = JSON.parse(localStorage.getItem('inboxguaranteed-email-draft'));
    expect(savedDraft.form.subject).toBe('Latest unsent subject');
    vi.unstubAllGlobals();
  });
});
