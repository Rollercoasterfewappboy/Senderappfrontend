// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('shows verifier diagnostics without the removed Passive Checks Only notice', async () => {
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

    expect(await screen.findByText(/Authorized Sending IP/)).toBeTruthy();
    expect(screen.queryByText(/Passive Checks Only/i)).toBeNull();
    expect(screen.queryByText(/Existing Sending IP status:/i)).toBeNull();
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

  it('reloads latest active job progress and results without starting another job', async () => {
    const activeJob = {
      _id: 'job-1',
      filename: 'contacts.csv',
      status: 'Processing',
      total: 3,
      processed: 1,
      valid: 1,
      invalid: 0,
      catchAll: 0,
      risky: 0,
      unknown: 0,
    };
    const latestJob = { ...activeJob, processed: 2, valid: 2 };
    let historyCalls = 0;
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') {
        return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
      }
      if (path === '/composition/sending-ip') return Promise.resolve({ data: { status: 'Authorized' } });
      if (path === '/email-verifier/jobs') {
        historyCalls += 1;
        return Promise.resolve({ data: { jobs: [historyCalls === 1 ? activeJob : latestJob] } });
      }
      if (path === '/email-verifier/jobs/job-1') return Promise.resolve({ data: { job: latestJob } });
      if (path.startsWith('/email-verifier/jobs/job-1/results')) {
        return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
      }
      return Promise.resolve({ data: {} });
    });

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);
    expect(await screen.findByText('Remaining: 2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reload Advanced Email Verifier' }));

    expect(await screen.findByText('Remaining: 1')).toBeTruthy();
    expect(await screen.findByText(/refreshed from the latest saved data/i)).toBeTruthy();
    expect(axios.get).toHaveBeenCalledWith('/email-verifier/jobs/job-1');
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('lets a user continue a saved Pending import after leaving the dashboard', async () => {
    const pendingJob = { _id: 'job-pending', filename: 'partial.csv', status: 'Pending', total: 4, processed: 0 };
    const startedJob = { ...pendingJob, status: 'Processing' };
    let latestJob = pendingJob;
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') {
        return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
      }
      if (path === '/composition/sending-ip') return Promise.resolve({ data: { status: 'Authorized' } });
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [pendingJob] } });
      if (path === '/email-verifier/jobs/job-pending') return Promise.resolve({ data: { job: latestJob } });
      if (path.startsWith('/email-verifier/jobs/job-pending/results')) {
        return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
      }
      return Promise.resolve({ data: {} });
    });
    axios.post.mockImplementation(() => {
      latestJob = startedJob;
      return Promise.resolve({ data: { job: startedJob } });
    });

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith('/email-verifier/jobs'));
    fireEvent.click(await screen.findByRole('button', { name: 'Start saved job' }));

    await waitFor(() => expect(axios.post).toHaveBeenCalledWith('/email-verifier/jobs/job-pending/start'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start saved job' })).toBeNull());
  });
});
