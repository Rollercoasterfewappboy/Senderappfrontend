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

vi.mock('../../utils/persistentImportFiles', () => ({
  clearPersistentImportFiles: vi.fn(),
  loadPersistentImportFiles: vi.fn(),
  savePersistentImportFiles: vi.fn(),
  savePersistentImportProgress: vi.fn(),
}));

import { clearPersistentImportFiles, loadPersistentImportFiles, savePersistentImportProgress } from '../../utils/persistentImportFiles';

describe('EmailVerifierDashboard', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
    loadPersistentImportFiles.mockResolvedValue(null);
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
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith('/email-verifier/jobs', expect.objectContaining({ timeout: expect.any(Number) })));
  });

  it('displays the verified verifier egress separately from the authorized Sending IP', async () => {
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') {
        return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
      }
      if (path === '/composition/sending-ip') {
        return Promise.resolve({ data: { status: 'Authorized', ip: '1.1.1.1' } });
      }
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [] } });
      if (path === '/email-verifier/network-diagnostics') {
        return Promise.resolve({
          data: {
            diagnostics: {
              authorizedSendingIp: '1.1.1.1',
              verifierHttpEgressIp: '8.8.8.8',
              dnsResolverAddresses: ['10.0.0.2'],
              matchesAuthorizedSendingIp: false,
              egressCheckProvider: 'api.ipify.org',
            },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Check verifier egress IP' }));

    expect(await screen.findByText('8.8.8.8')).toBeTruthy();
    expect(screen.getByText('Does not match')).toBeTruthy();
    expect(screen.getByText('10.0.0.2')).toBeTruthy();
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

  it('shows Domain Verified separately from unconfirmed mailbox existence', async () => {
    const savedJob = {
      _id: 'job-valid',
      filename: 'contacts.csv',
      status: 'Completed',
      total: 1,
      processed: 1,
      valid: 1,
      invalid: 0,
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
      if (path.startsWith('/email-verifier/jobs/job-valid/results')) {
        return Promise.resolve({
          data: {
            results: [{
              _id: 'result-1',
              originalEmail: 'person@example.com',
              status: 'Valid',
              verificationLevel: 'Domain Verified',
              mailboxExistence: 'Unconfirmed',
              domainStatus: 'Valid',
              dnsStatus: 'Resolved',
              mxStatus: 'Valid MX Found',
              confidence: 'Medium',
              reason: 'Valid syntax and MX mail routing were established. Individual mailbox existence remains unconfirmed.',
              dnsRecords: { a: [], aaaa: [], cname: [] },
              mxRecords: [{ exchange: 'mx.example.com', priority: 10 }],
            }],
            pagination: { page: 1, totalPages: 1, total: 1 },
          },
        });
      }
      return Promise.resolve({ data: { job: savedJob } });
    });

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);

    await waitFor(() => expect(axios.get).toHaveBeenCalledWith(expect.stringMatching(/\/email-verifier\/jobs\/job-valid\/results\?/), expect.objectContaining({ timeout: expect.any(Number) })));
    expect(await screen.findByText('Domain Verified')).toBeTruthy();
    expect(screen.getByText('Unconfirmed')).toBeTruthy();
    expect(screen.getByText(/individual mailbox existence remains unconfirmed/i)).toBeTruthy();
  });

  it('saves all three classified files to the selected Electron folder and prevents duplicate exports', async () => {
    const savedJob = {
      _id: 'job-export',
      filename: 'contacts.csv',
      status: 'Completed',
      total: 3,
      processed: 3,
      valid: 99,
      invalid: 88,
      risky: 77,
    };
    let resolveFirstFile;
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') {
        return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
      }
      if (path === '/composition/sending-ip') return Promise.resolve({ data: { status: 'Authorized' } });
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [savedJob] } });
      if (path.startsWith('/email-verifier/jobs/job-export/results')) {
        return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
      }
      return Promise.resolve({ data: { job: savedJob } });
    });
    const electronAPI = {
      chooseVerifierExportDirectory: vi.fn().mockResolvedValue({
        cancelled: false,
        exportId: 'verifier-export-id',
        directoryName: 'Verifier Export 2026-01-01',
      }),
      streamVerifierExportFile: vi.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { resolveFirstFile = resolve; }))
        .mockResolvedValue({ success: true, count: 1 }),
      finishVerifierExportFile: vi.fn().mockResolvedValue({ success: true }),
      closeVerifierExport: vi.fn().mockResolvedValue({ success: true }),
    };
    const originalElectronApi = Object.getOwnPropertyDescriptor(window, 'electronAPI');
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });

    try {
      render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));

      expect(await screen.findByRole('button', { name: 'Exporting CSV…' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Export TXT' })).toBeDisabled();
      await waitFor(() => expect(electronAPI.streamVerifierExportFile).toHaveBeenCalledTimes(1));
      expect(electronAPI.streamVerifierExportFile).toHaveBeenCalledWith(expect.objectContaining({
        exportId: 'verifier-export-id',
        filename: 'Valid.csv',
        expectedCount: null,
        url: expect.stringContaining('classification=Valid'),
      }));
      expect(screen.queryByText(/export completed/i)).toBeNull();

      resolveFirstFile({ success: true, count: 1 });
      expect(await screen.findByText(/CSV export completed: all 3 files saved \(3 addresses\)/)).toBeTruthy();
      expect(electronAPI.streamVerifierExportFile.mock.calls.map(([payload]) => payload.filename)).toEqual([
        'Valid.csv',
        'Invalid.csv',
        'Risky.csv',
      ]);
      expect(electronAPI.finishVerifierExportFile).toHaveBeenCalledTimes(3);
      expect(electronAPI.closeVerifierExport).toHaveBeenCalledWith({ exportId: 'verifier-export-id', success: true });
    } finally {
      if (originalElectronApi) Object.defineProperty(window, 'electronAPI', originalElectronApi);
      else delete window.electronAPI;
    }
  });

  it('reports a failed classification export and does not announce success', async () => {
    const savedJob = {
      _id: 'job-export-failure',
      filename: 'contacts.csv',
      status: 'Completed',
      total: 3,
      processed: 3,
      valid: 1,
      invalid: 1,
      risky: 1,
    };
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') return Promise.resolve({ data: { active: true, license: { licenseType: 'Lifetime' } } });
      if (path === '/composition/sending-ip') return Promise.resolve({ data: { status: 'Authorized' } });
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [savedJob] } });
      if (path.startsWith('/email-verifier/jobs/job-export-failure/results')) {
        return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
      }
      return Promise.resolve({ data: { job: savedJob } });
    });
    const electronAPI = {
      chooseVerifierExportDirectory: vi.fn().mockResolvedValue({
        cancelled: false,
        exportId: 'failed-export-id',
        directoryName: 'Verifier Export',
      }),
      streamVerifierExportFile: vi.fn()
        .mockResolvedValueOnce({ success: true, count: 1 })
        .mockRejectedValueOnce(new Error('Verifier export failed with HTTP 503.')),
      finishVerifierExportFile: vi.fn().mockResolvedValue({ success: true }),
      closeVerifierExport: vi.fn().mockResolvedValue({ success: true }),
    };
    const originalElectronApi = Object.getOwnPropertyDescriptor(window, 'electronAPI');
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: electronAPI });

    try {
      render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid\.csv: Verifier export failed with HTTP 503/);
      expect(screen.queryByText(/CSV export completed/i)).toBeNull();
      expect(electronAPI.closeVerifierExport).toHaveBeenCalledWith({ exportId: 'failed-export-id', success: false });
    } finally {
      if (originalElectronApi) Object.defineProperty(window, 'electronAPI', originalElectronApi);
      else delete window.electronAPI;
    }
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
    expect(axios.get).toHaveBeenCalledWith('/email-verifier/jobs/job-1', expect.objectContaining({ timeout: expect.any(Number) }));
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
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith('/email-verifier/jobs', expect.objectContaining({ timeout: expect.any(Number) })));
    fireEvent.click(await screen.findByRole('button', { name: 'Start saved job' }));

    await waitFor(() => expect(axios.post).toHaveBeenCalledWith('/email-verifier/jobs/job-pending/start', {}, expect.objectContaining({ timeout: expect.any(Number) })));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start saved job' })).toBeNull());
  });

  it('resumes a job paused by a network interruption when connectivity is available', async () => {
    const recoveredJob = {
      _id: 'job-recovered',
      filename: 'contacts.csv',
      status: 'Paused',
      networkStatus: 'Reconnecting',
      total: 2,
      processed: 1,
      valid: 1,
      invalid: 0,
      catchAll: 0,
      risky: 0,
      unknown: 0,
    };
    const resumedJob = { ...recoveredJob, status: 'Processing', networkStatus: 'Verifying' };
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') return Promise.resolve({ data: { active: true } });
      if (path === '/composition/sending-ip') return Promise.resolve({ data: { status: 'Authorized' } });
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [recoveredJob] } });
      if (path.startsWith('/email-verifier/jobs/job-recovered/results')) {
        return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
      }
      return Promise.resolve({ data: { job: resumedJob } });
    });
    axios.post.mockResolvedValue({ data: { job: resumedJob } });

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);

    await waitFor(() => expect(axios.post).toHaveBeenCalledWith(
      '/email-verifier/jobs/job-recovered/start',
      {},
      expect.objectContaining({ timeout: expect.any(Number) }),
    ));
    expect(await screen.findByText('contacts.csv · Verifying')).toBeTruthy();
  });

  it('restores a pending verifier import from its persisted batch checkpoint', async () => {
    const pendingJob = { _id: 'job-import', filename: 'contacts.txt', status: 'Pending', total: 0, processed: 0 };
    const resumedJob = { ...pendingJob, status: 'Processing', networkStatus: 'Verifying', total: 1 };
    loadPersistentImportFiles.mockResolvedValue({
      files: [{ file: { name: 'recovered.txt', text: async () => 'restored@example.com' }, nextBatchIndex: 0 }],
    });
    axios.get.mockImplementation((path) => {
      if (path === '/email-verifier/license') return Promise.resolve({ data: { active: true } });
      if (path === '/composition/sending-ip') return Promise.resolve({ data: { status: 'Authorized' } });
      if (path === '/email-verifier/jobs') return Promise.resolve({ data: { jobs: [pendingJob] } });
      if (path.startsWith(`/email-verifier/jobs/${pendingJob._id}/results`)) {
        return Promise.resolve({ data: { results: [], pagination: { page: 1, totalPages: 0, total: 0 } } });
      }
      return Promise.resolve({ data: { job: resumedJob } });
    });
    axios.post.mockImplementation((path) => Promise.resolve({
      data: { job: path.endsWith('/start') ? resumedJob : pendingJob },
    }));

    render(<MemoryRouter><EmailVerifierDashboard /></MemoryRouter>);

    await waitFor(() => expect(axios.post).toHaveBeenCalledWith(
      `/email-verifier/jobs/${pendingJob._id}/records`,
      {
        records: [{ email: 'restored@example.com', source: 'recovered.txt' }],
        batchId: `${pendingJob._id}:0:0`,
      },
      expect.objectContaining({ timeout: expect.any(Number) }),
    ));
    await waitFor(() => expect(axios.post).toHaveBeenCalledWith(
      `/email-verifier/jobs/${pendingJob._id}/start`,
      {},
      expect.objectContaining({ timeout: expect.any(Number) }),
    ));
    expect(savePersistentImportProgress).toHaveBeenCalledWith('verifier', pendingJob._id, 0, 1);
    expect(clearPersistentImportFiles).toHaveBeenCalledWith('verifier', pendingJob._id);
  });
});
