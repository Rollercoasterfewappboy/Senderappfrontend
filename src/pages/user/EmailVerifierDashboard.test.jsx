// @vitest-environment jsdom

import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import EmailVerifierDashboard from './EmailVerifierDashboard';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

describe('EmailVerifierDashboard', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('displays the shared Sending IP status without implying it verifies a mailbox', async () => {
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') {
        return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
      }
      if (path === '/composition/sending-ip') {
        return Promise.resolve({ data: { status: 'Authorized' } });
      }
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [] } });
      return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
    });

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);

    expect(await screen.findByText(/Existing Sending IP status: Authorized/)).toBeTruthy();
    expect(screen.getByText(/does not guarantee mailbox verification/i)).toBeTruthy();
    expect(screen.getByText('Port 25')).toBeTruthy();
    expect(screen.getAllByText('Not Tested').length).toBeGreaterThan(0);
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith('/email-verifier/jobs'));
  });

  it('shows the one-time license activation flow when no verifier license is active', async () => {
    axios.get.mockImplementation((path) => Promise.resolve({
      data: path === '/email-verifier/license'
        ? { active: false, license: null }
        : { status: 'Not Registered' },
    }));

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);

    expect(await screen.findByText('Lifetime License Activation')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Contact Global Admin' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Activate Lifetime License' })).toBeDisabled();
  });

  it('shows imported, removed-duplicate and unique-address counts for a saved job', async () => {
    const savedJob = {
      _id: 'job-1',
      filename: 'contacts.csv',
      status: 'Completed',
      imported: 5,
      duplicatesRemoved: 2,
      total: 3,
      processed: 3,
      valid: 1,
      invalid: 2,
      catchAll: 0,
      risky: 0,
      unknown: 0,
    };
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') {
        return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
      }
      if (path === '/composition/sending-ip') return Promise.resolve({ data: { status: 'Authorized' } });
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [savedJob] } });
      if (path.startsWith('/email-verifier/jobs/job-1/results')) {
        return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
      }
      return Promise.resolve({ data: { job: savedJob } });
    });

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);

    expect(await screen.findByText('Imported: 5')).toBeTruthy();
    expect(screen.getByText('Duplicates removed: 2')).toBeTruthy();
    expect(screen.getByText('Unique to process: 3')).toBeTruthy();
  });
});
