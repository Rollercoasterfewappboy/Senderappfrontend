import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from '../../utils/apiClient';
import { refreshApplicationLicenseStatus, subscribeApplicationLicenseStatus } from '../../utils/licenseState';
import { getProviderExportFilename, getSorterExportUrl } from '../../utils/sorterExport';
import { createClientRequestId, withNetworkRetry } from '../../utils/networkRetry';
import {
  clearPersistentImportFiles,
  loadPersistentImportFiles,
  savePersistentImportFiles,
  savePersistentImportProgress,
} from '../../utils/persistentImportFiles';

const EMAIL_PATTERN = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/gi;
const ACTIVE_STATES = new Set(['Pending', 'Queued', 'Processing', 'Pause Requested', 'Cancellation Requested']);

function extractAddressCandidates(text) {
  const normalizedText = String(text || '').replace(/\s*@\s*/g, '@');
  const found = normalizedText.match(EMAIL_PATTERN) || [];
  const candidateTokens = normalizedText.split(/[\s,;]+/).filter((value) => value.includes('@'));
  return [...found, ...candidateTokens.filter((value) => !found.some((email) => email.toLowerCase() === value.toLowerCase()))]
    .map((value) => value.replace(/^[<("'`]+|[>"),;:'`]+$/g, '').trim())
    .filter(Boolean);
}

async function streamFileInBatches(file, onBatch, onProgress) {
  let buffer = '';
  let pending = [];
  let bytesRead = 0;
  const flush = async () => {
    if (!pending.length) return;
    await onBatch(pending);
    pending = [];
  };
  const consume = async (text) => {
    pending.push(...extractAddressCandidates(text));
    while (pending.length >= 250) {
      await onBatch(pending.splice(0, 250));
    }
  };

  if (typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytesRead += value.byteLength;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 1024) {
        const safeBoundary = buffer.length - 320;
        const lastSeparator = Math.max(
          buffer.lastIndexOf('\n', safeBoundary),
          buffer.lastIndexOf('\r', safeBoundary),
          buffer.lastIndexOf(',', safeBoundary),
          buffer.lastIndexOf(';', safeBoundary),
          buffer.lastIndexOf(' ', safeBoundary),
          buffer.lastIndexOf('\t', safeBoundary),
        );
        if (lastSeparator >= 0) {
          await consume(buffer.slice(0, lastSeparator));
          buffer = buffer.slice(lastSeparator + 1);
        }
      }
      onProgress(bytesRead, file.size);
    }
    buffer += decoder.decode();
  } else {
    buffer = await file.text();
    bytesRead = file.size;
    onProgress?.(bytesRead, file.size);
  }
  await consume(buffer);
  await flush();
}

async function uploadPersistentFile(job, file, fileIndex, nextBatchIndex, requestWithRecovery, onProgress) {
  let batchIndex = 0;
  await streamFileInBatches(file, async (emails) => {
    const currentBatchIndex = batchIndex;
    batchIndex += 1;
    if (currentBatchIndex < nextBatchIndex) return;
    const batchId = `${job._id}:${fileIndex}:${currentBatchIndex}`;
    const records = emails.map((email) => ({ email, source: file.name }));
    await requestWithRecovery((timeout) => axios.post(
      `/sorter/jobs/${job._id}/records`,
      { records, batchId },
      { timeout },
    ));
    await savePersistentImportProgress('sorter', job._id, fileIndex, currentBatchIndex + 1);
  }, onProgress);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function EmailSorterDashboard() {
  const fileInputRef = useRef(null);
  const recoveringJobRef = useRef(false);
  const activeImportJobsRef = useRef(new Set());
  const [providers, setProviders] = useState([]);
  const [providerCounts, setProviderCounts] = useState({});
  const [license, setLicense] = useState(null);
  const [licenseActive, setLicenseActive] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [activationBusy, setActivationBusy] = useState(false);
  const [licenseError, setLicenseError] = useState('');
  const [contactInfoVisible, setContactInfoVisible] = useState(false);
  const [notice, setNotice] = useState('');
  const [jobs, setJobs] = useState([]);
  const [job, setJob] = useState(null);
  const [search, setSearch] = useState('');
  const [paste, setPaste] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState('');
  const [view, setView] = useState('dashboard');
  const [selectedProvider, setSelectedProvider] = useState('');
  const [results, setResults] = useState([]);
  const [resultsPagination, setResultsPagination] = useState({ page: 1, total: 0, totalPages: 0 });
  const [resultSearch, setResultSearch] = useState('');
  const [resultStatus, setResultStatus] = useState('');
  const [sortBy, setSortBy] = useState('originalEmail');
  const [sortOrder, setSortOrder] = useState('asc');
  const [selectedResultIds, setSelectedResultIds] = useState([]);
  const [expandedResultId, setExpandedResultId] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState('csv');
  const [exporting, setExporting] = useState(false);
  const [cache, setCache] = useState([]);
  const [cacheSearch, setCacheSearch] = useState('');
  const [selectedCacheIds, setSelectedCacheIds] = useState([]);
  const [cacheRefreshing, setCacheRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [networkStatus, setNetworkStatus] = useState('');

  const requestWithRecovery = useCallback((request) => withNetworkRetry(request, {
    onStatus: setNetworkStatus,
  }), []);

  useEffect(() => {
    const onOffline = () => setNetworkStatus('Network Interrupted');
    const onOnline = () => setNetworkStatus('Reconnecting');
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  const loadLicenseAndCatalog = useCallback(async () => {
    const [licenseResponse, providerResponse] = await Promise.all([
      requestWithRecovery((timeout) => axios.get('/sorter/license', { timeout })),
      requestWithRecovery((timeout) => axios.get('/sorter/providers', { timeout })),
    ]);
    setLicense(licenseResponse.data.license || null);
    setLicenseActive(Boolean(licenseResponse.data.active));
    setProviders(providerResponse.data.providers || []);
  }, [requestWithRecovery]);

  const loadJobs = useCallback(async () => {
    const response = await requestWithRecovery((timeout) => axios.get('/sorter/jobs', { timeout }));
    const loadedJobs = response.data.jobs || [];
    setJobs(loadedJobs);
    setJob((current) => loadedJobs.find((item) => item._id === current?._id)
      || loadedJobs.find((item) => ACTIVE_STATES.has(item.status))
      || loadedJobs[0]
      || null);
  }, [requestWithRecovery]);

  const loadProviderCounts = useCallback(async (jobId) => {
    if (!jobId) {
      setProviderCounts({});
      return {};
    }
    const response = await requestWithRecovery((timeout) => axios.get(`/sorter/jobs/${jobId}/providers`, { timeout }));
    const counts = Object.fromEntries((response.data.providers || []).map((item) => [item.name, item]));
    setProviderCounts(counts);
    return counts;
  }, [requestWithRecovery]);

  useEffect(() => {
    Promise.all([loadLicenseAndCatalog()])
      .catch((requestError) => setError(requestError.response?.data?.error || requestError.message || 'Unable to load Email Sorter.'));
  }, [loadLicenseAndCatalog]);

  useEffect(() => subscribeApplicationLicenseStatus((status) => {
    if (status?.globalActive || status?.features?.sorter?.active) setLicenseActive(true);
    else if (status) setLicenseActive(false);
  }), []);

  useEffect(() => {
    if (!licenseActive) return;
    loadJobs().catch((requestError) => setError(requestError.response?.data?.error || requestError.message || 'Unable to load sorter jobs.'));
  }, [licenseActive, loadJobs]);

  useEffect(() => {
    if (!licenseActive || !job?._id) {
      setProviderCounts({});
      return;
    }
    loadProviderCounts(job._id).catch((requestError) => {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to load provider counts.');
    });
  }, [licenseActive, job?._id, loadProviderCounts]);

  useEffect(() => {
    if (!job?._id || !ACTIVE_STATES.has(job.status)) return undefined;
    let stopped = false;
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const response = await requestWithRecovery((timeout) => axios.get(`/sorter/jobs/${job._id}`, { timeout }));
        if (stopped) return;
        const updatedJob = response.data.job;
        setNetworkStatus(updatedJob.networkStatus || '');
        setJob(updatedJob);
        setJobs((current) => current.map((item) => item._id === job._id ? updatedJob : item));
        if (!ACTIVE_STATES.has(updatedJob.status)) {
          loadProviderCounts(job._id).catch((requestError) => {
            if (!stopped) setError(requestError.response?.data?.error || requestError.message || 'Unable to refresh provider counts.');
          });
        }
      } catch (requestError) {
        if (!stopped) {
          setNetworkStatus('Network Interrupted');
          setError(requestError.response?.data?.error || requestError.message || 'Unable to refresh task progress. Saved results are safe; reconnecting will restore this task.');
        }
      } finally {
        polling = false;
      }
    }, 1200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [job?._id, job?.status, loadProviderCounts, requestWithRecovery]);

  useEffect(() => {
    if (!licenseActive) return undefined;
    const resumeRecoveredJob = async (availableJobs) => {
      if (recoveringJobRef.current) return;
      for (const candidate of availableJobs) {
        if (candidate.status !== 'Pending' || activeImportJobsRef.current.has(candidate._id)) continue;
        const savedImport = await loadPersistentImportFiles('sorter', candidate._id);
        if (!savedImport) continue;
        activeImportJobsRef.current.add(candidate._id);
        try {
          setNetworkStatus('Resuming');
          for (let index = 0; index < savedImport.files.length; index += 1) {
            const savedFile = savedImport.files[index];
            await uploadPersistentFile(candidate, savedFile.file, index, savedFile.nextBatchIndex || 0, requestWithRecovery);
          }
          await clearPersistentImportFiles('sorter', candidate._id);
          const started = await requestWithRecovery((timeout) => axios.post(
            `/sorter/jobs/${candidate._id}/start`,
            {},
            { timeout },
          ));
          setJob(started.data.job);
          setJobs((current) => current.map((item) => item._id === candidate._id ? started.data.job : item));
          setNetworkStatus('');
        } finally {
          activeImportJobsRef.current.delete(candidate._id);
        }
      }
      const recovered = availableJobs.find((item) => item.status === 'Paused' && item.networkStatus === 'Reconnecting');
      if (!recovered) return;
      recoveringJobRef.current = true;
      try {
        setNetworkStatus('Resuming');
        const response = await requestWithRecovery((timeout) => axios.post(
          `/sorter/jobs/${recovered._id}/resume`,
          {},
          { timeout },
        ));
        setJob(response.data.job);
        setJobs((current) => current.map((item) => item._id === recovered._id ? response.data.job : item));
        setNetworkStatus('');
      } catch (requestError) {
        setNetworkStatus('Network Interrupted');
        setError(requestError.response?.data?.error || requestError.message || 'Unable to resume the saved sorting task.');
      } finally {
        recoveringJobRef.current = false;
      }
    };
    const recoverWhenOnline = async () => {
      if (recoveringJobRef.current) return;
      try {
        await resumeRecoveredJob(await loadJobs());
      } catch (requestError) {
        setNetworkStatus('Network Interrupted');
        setError(requestError.response?.data?.error || requestError.message || 'Unable to load saved sorting jobs.');
      }
    };
    const onOnline = () => { recoverWhenOnline(); };
    window.addEventListener('online', onOnline);
    if (navigator.onLine !== false) resumeRecoveredJob(jobs);
    return () => window.removeEventListener('online', onOnline);
  }, [jobs, licenseActive, loadJobs, requestWithRecovery]);

  const activateLicense = async (event) => {
    event.preventDefault();
    setActivationBusy(true);
    setLicenseError('');
    try {
      const response = await requestWithRecovery((timeout) => axios.post(
        '/sorter/license/redeem',
        { key: licenseKey.trim() },
        { timeout },
      ));
      setLicense(response.data.license);
      setLicenseActive(true);
      setLicenseKey('');
      setNotice(response.data.message || 'Email Sorter Pro Max Activated Successfully');
      setView('dashboard');
      await refreshApplicationLicenseStatus();
    } catch (requestError) {
      setLicenseError(requestError.response?.data?.error || 'Unable to validate license key.');
    } finally {
      setActivationBusy(false);
    }
  };

  const makeJob = async (filename) => {
    const clientRequestId = createClientRequestId();
    const response = await requestWithRecovery((timeout) => axios.post(
      '/sorter/jobs',
      { filename, clientRequestId },
      { timeout },
    ));
    const created = response.data.job;
    setJob(created);
    setJobs((current) => [created, ...current]);
    return created;
  };

  const uploadToJob = async (targetJob, records, source = '') => {
    for (let index = 0; index < records.length; index += 250) {
      const batchId = createClientRequestId();
      const batch = records.slice(index, index + 250).map((record) => (
        typeof record === 'string' ? { email: record, source } : record
      ));
      await requestWithRecovery((timeout) => axios.post(
        `/sorter/jobs/${targetJob._id}/records`,
        { records: batch, batchId },
        { timeout },
      ));
    }
  };

  const startJob = async (targetJob) => {
    const response = await requestWithRecovery((timeout) => axios.post(`/sorter/jobs/${targetJob._id}/start`, {}, { timeout }));
    setJob(response.data.job);
    setJobs((current) => current.map((item) => item._id === targetJob._id ? response.data.job : item));
    setNetworkStatus('');
    setNotice('Task started. Progress and results are saved automatically.');
  };

  const importPastedList = async () => {
    const addresses = extractAddressCandidates(paste);
    if (!addresses.length) {
      setError('Paste email addresses first.');
      return;
    }
    setImportBusy(true);
    setError('');
    setNotice('');
    try {
      const targetJob = await makeJob('Pasted email list');
      await uploadToJob(targetJob, addresses, 'Pasted input');
      await startJob(targetJob);
      setPaste('');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to import pasted addresses.');
    } finally {
      setImportBusy(false);
      setImportProgress('');
    }
  };

  const importFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const unsupported = files.find((file) => !/\.(txt|csv)$/i.test(file.name));
    if (unsupported) {
      setError('This first sorter release supports streamed TXT and CSV imports. XLS/XLSX imports are not yet available.');
      return;
    }
    setImportBusy(true);
    setError('');
    setNotice('');
    let targetJobId = null;
    try {
      const targetJob = await makeJob(files.map((file) => file.name).join(', '));
      targetJobId = targetJob._id;
      activeImportJobsRef.current.add(targetJob._id);
      await savePersistentImportFiles('sorter', targetJob._id, files);
      const savedImport = await loadPersistentImportFiles('sorter', targetJob._id);
      const totalBytes = files.reduce((total, file) => total + file.size, 0);
      let finishedBytes = 0;
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const savedFile = savedImport.files[index];
        await uploadPersistentFile(
          targetJob,
          savedFile.file,
          index,
          savedFile.nextBatchIndex || 0,
          requestWithRecovery,
          (read) => {
          const progress = totalBytes ? Math.round(((finishedBytes + read) / totalBytes) * 100) : 100;
          setImportProgress(`Reading ${file.name}: ${progress}%`);
          },
        );
        finishedBytes += file.size;
      }
      await clearPersistentImportFiles('sorter', targetJob._id);
      await startJob(targetJob);
      setImportProgress('');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to import selected files.');
    } finally {
      if (targetJobId) activeImportJobsRef.current.delete(targetJobId);
      setImportBusy(false);
      setImportProgress('');
    }
  };

  const controlJob = async (action) => {
    if (!job?._id) return;
    setError('');
    try {
      const response = await requestWithRecovery((timeout) => axios.post(`/sorter/jobs/${job._id}/${action}`, {}, { timeout }));
      setJob(response.data.job);
      setJobs((current) => current.map((item) => item._id === job._id ? response.data.job : item));
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || `Unable to ${action} task.`);
    }
  };

  const openProvider = async (provider, page = 1, zimbraOnly = false, jobId = job?._id, queryOverrides = {}) => {
    if (!jobId) {
      setError('Import an email list and start a task to view provider results.');
      return;
    }
    setError('');
    setSelectedProvider(provider || '');
    setView('results');
    try {
      const params = new URLSearchParams({ page: String(page), limit: '100' });
      if (provider && !zimbraOnly) params.set('provider', provider);
      if (zimbraOnly) params.set('zimbra', 'true');
      const activeSearch = queryOverrides.search ?? resultSearch;
      const activeStatus = queryOverrides.status ?? resultStatus;
      const activeSortBy = queryOverrides.sortBy ?? sortBy;
      const activeSortOrder = queryOverrides.sortOrder ?? sortOrder;
      if (activeSearch.trim()) params.set('search', activeSearch.trim());
      if (activeStatus) params.set('status', activeStatus);
      params.set('sortBy', activeSortBy);
      params.set('sortOrder', activeSortOrder);
      const response = await requestWithRecovery((timeout) => axios.get(`/sorter/jobs/${jobId}/results?${params.toString()}`, { timeout }));
      setResults(response.data.results || []);
      setResultsPagination(response.data.pagination || { page: 1, total: 0, totalPages: 0 });
      setSelectedResultIds([]);
      setExpandedResultId('');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to load provider results.');
    }
  };

  const downloadProvider = async (format, provider = '') => {
    if (!job?._id) return;
    try {
      const params = new URLSearchParams({ format });
      if (provider === 'Zimbra Judge') params.set('zimbra', 'true');
      else if (provider) params.set('provider', provider);
      const response = await requestWithRecovery((timeout) => axios.get(`/sorter/jobs/${job._id}/export?${params.toString()}`, { responseType: 'blob', timeout }));
      downloadBlob(response.data, `${(provider || 'sorter-results').replace(/[^a-z0-9_-]+/gi, '_')}.${format}`);
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to export results.');
    }
  };

  const exportAllProviders = async (event) => {
    event.preventDefault();
    if (!job?._id || exporting) return;
    setExporting(true);
    setError('');
    setNotice('');
    let electronSession = null;
    let destinationLabel = '';
    try {
      let directoryHandle = null;
      if (window.electronAPI?.chooseSorterExportDirectory) {
        const selected = await window.electronAPI.chooseSorterExportDirectory();
        if (selected.cancelled) return;
        electronSession = selected.exportId;
        destinationLabel = selected.directoryName;
      } else if (window.showDirectoryPicker) {
        directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        destinationLabel = directoryHandle.name || 'selected folder';
      } else {
        throw new Error('Folder export is not supported by this browser. Use InboxGuaranteed Desktop or a Chromium-based browser.');
      }

      const providerResponse = await requestWithRecovery((timeout) => axios.get(`/sorter/jobs/${job._id}/providers`, { timeout }));
      const exportProviders = (providerResponse.data.providers || []).filter((item) => item.count > 0);
      setProviderCounts(Object.fromEntries(exportProviders.map((item) => [item.name, item])));
      if (!exportProviders.length) {
        setNotice('There are no classified provider addresses to export for this task.');
        setExportDialogOpen(false);
        return;
      }

      const usedNames = new Set();
      const failures = [];
      let exportedFiles = 0;
      let exportedAddresses = 0;
      for (const provider of exportProviders) {
        const filename = getProviderExportFilename(provider.name, exportFormat, usedNames);
        let writable = null;
        let fileStarted = false;
        try {
          setImportProgress(`Exporting ${provider.name} (${provider.count} addresses)…`);
          if (directoryHandle) {
            const fileHandle = await directoryHandle.getFileHandle(filename, { create: true });
            writable = await fileHandle.createWritable();
          }

          const url = getSorterExportUrl(axios.defaults.baseURL, job._id, provider.name, exportFormat);
          const headers = {};
          const authorization = axios.defaults.headers.common.Authorization || (localStorage.getItem('token') ? `Bearer ${localStorage.getItem('token')}` : '');
          if (authorization) headers.Authorization = authorization;
          if (electronSession) {
            fileStarted = true;
            await window.electronAPI.streamSorterExportFile({
              exportId: electronSession,
              filename,
              url,
              authorization,
              expectedCount: provider.count,
            });
            await window.electronAPI.finishSorterExportFile({ exportId: electronSession, filename, success: true });
            exportedFiles += 1;
            exportedAddresses += provider.count;
            continue;
          }
          const response = await fetch(url, { headers, credentials: 'include' });
          if (!response.ok || !response.body) {
            const responseText = await response.text().catch(() => '');
            throw new Error(responseText || `Server returned HTTP ${response.status}`);
          }

          const reader = response.body.getReader();
          let exportedCount = 0;
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            for (const byte of value) {
              if (byte === 10) exportedCount += 1;
            }
            await writable.write(value);
          }
          if (exportedCount !== provider.count) {
            throw new Error(`Provider export count mismatch: expected ${provider.count}, received ${exportedCount}.`);
          }
          await writable.close();
          exportedFiles += 1;
          exportedAddresses += provider.count;
        } catch (fileError) {
          if (directoryHandle && writable) {
            await writable.abort().catch(() => {});
          } else if (electronSession && fileStarted) {
            await window.electronAPI.finishSorterExportFile({ exportId: electronSession, filename, success: false }).catch(() => {});
          }
          failures.push(`${filename}: ${fileError.message || 'export failed'}`);
        }
      }

      const summary = `Export ${failures.length ? 'partially completed' : 'completed'}: ${exportedFiles} provider file(s), ${exportedAddresses} unique email address(es), saved to ${destinationLabel}.`;
      setNotice(failures.length ? `${summary} Failed: ${failures.join('; ')}` : summary);
      setExportDialogOpen(false);
    } catch (requestError) {
      if (requestError.name !== 'AbortError') {
        setError(requestError.response?.data?.error || requestError.message || 'Unable to export provider lists.');
      }
    } finally {
      if (electronSession) {
        await window.electronAPI.closeSorterExport(electronSession).catch(() => {});
      }
      setImportProgress('');
      setExporting(false);
    }
  };

  const reloadSorter = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setError('');
    setNotice('');
    try {
      const [catalogResponse, jobsResponse] = await Promise.all([
        requestWithRecovery((timeout) => axios.get('/sorter/providers', { timeout })),
        requestWithRecovery((timeout) => axios.get('/sorter/jobs', { timeout })),
      ]);
      const loadedJobs = jobsResponse.data.jobs || [];
      const refreshedJob = loadedJobs.find((item) => item._id === job?._id)
        || loadedJobs.find((item) => ACTIVE_STATES.has(item.status))
        || loadedJobs[0]
        || null;
      if (refreshedJob?._id) {
        const latest = await requestWithRecovery((timeout) => axios.get(`/sorter/jobs/${refreshedJob._id}`, { timeout }));
        refreshedJob && Object.assign(refreshedJob, latest.data.job);
        await loadProviderCounts(refreshedJob._id);
      } else {
        setProviderCounts({});
      }
      setProviders(catalogResponse.data.providers || []);
      setJobs(loadedJobs);
      setJob(refreshedJob);
      setNetworkStatus(refreshedJob?.networkStatus || '');
      if (view === 'results' && refreshedJob?._id) {
        await openProvider(selectedProvider, resultsPagination.page || 1, selectedProvider === 'Zimbra Judge', refreshedJob._id);
      } else if (view === 'cache') {
        const response = await requestWithRecovery((timeout) => axios.get('/sorter/cache', { timeout }));
        setCache(response.data.entries || []);
      }
      setNotice('Email Sorter Pro refreshed from the latest saved task and results. Active processing was not interrupted.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to reload Email Sorter Pro.');
    } finally {
      setRefreshing(false);
    }
  };

  const clearJob = async () => {
    if (!job?._id || !window.confirm('Delete this saved sorting task and its results?')) return;
    try {
      await requestWithRecovery((timeout) => axios.delete(`/sorter/jobs/${job._id}`, { timeout }));
      const remaining = jobs.filter((item) => item._id !== job._id);
      setJobs(remaining);
      setJob(remaining[0] || null);
      setResults([]);
      setView('dashboard');
      setNotice('The selected sorting task and its records were deleted.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to delete task.');
    }
  };

  const openCache = async () => {
    setView('cache');
    try {
      const response = await requestWithRecovery((timeout) => axios.get('/sorter/cache', { timeout }));
      setCache(response.data.entries || []);
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to load learned cache.');
    }
  };

  const refreshSelectedCache = async () => {
    if (!selectedCacheIds.length) return;
    setCacheRefreshing(true);
    setError('');
    try {
      const refreshResponse = await requestWithRecovery((timeout) => axios.post('/sorter/cache/refresh', { ids: selectedCacheIds }, { timeout }));
      const response = await requestWithRecovery((timeout) => axios.get('/sorter/cache', { timeout }));
      setCache(response.data.entries || []);
      const refreshedIds = refreshResponse.data.refreshedIds || [];
      setSelectedCacheIds((ids) => ids.filter((id) => !refreshedIds.includes(id)));
      const pendingCount = selectedCacheIds.length - refreshedIds.length;
      setNotice(`${refreshedIds.length} cache entr${refreshedIds.length === 1 ? 'y was' : 'ies were'} refreshed.${pendingCount ? ` ${pendingCount} remain selected because of a temporary DNS issue or the 20-entry refresh limit.` : ''}`);
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to refresh selected cache entries.');
    } finally {
      setCacheRefreshing(false);
    }
  };

  const clearCache = async () => {
    try {
      await requestWithRecovery((timeout) => axios.delete('/sorter/cache', { timeout }));
      setCache([]);
      setSelectedCacheIds([]);
      setNotice('Learned cache cleared.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to clear learned cache.');
    }
  };

  const providerCatalogue = useMemo(() => {
    const catalogue = new Map(providers.map((provider) => [provider.name, { ...provider }]));
    for (const [name, result] of Object.entries(providerCounts)) {
      if (!catalogue.has(name)) catalogue.set(name, { name, category: result.category || 'Mail hosting / provider' });
    }
    return [...catalogue.values()]
      .filter((provider) => provider.name.toLowerCase().includes(search.toLowerCase())
        || provider.category.toLowerCase().includes(search.toLowerCase()))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [providers, providerCounts, search]);

  const changeResultSort = (field) => {
    const nextOrder = sortBy === field && sortOrder === 'asc' ? 'desc' : 'asc';
    setSortBy(field);
    setSortOrder(nextOrder);
    openProvider(selectedProvider, 1, selectedProvider === 'Zimbra Judge', job?._id, { sortBy: field, sortOrder: nextOrder });
  };

  const toggleVisibleSelection = (checked) => {
    const visibleIds = results.map((item) => item._id);
    setSelectedResultIds((current) => checked
      ? [...new Set([...current, ...visibleIds])]
      : current.filter((id) => !visibleIds.includes(id)));
  };

  const progress = job?.total ? Math.min(100, Math.round((job.processed / job.total) * 100)) : 0;
  const importedCount = Number.isFinite(job?.imported) ? job.imported : '—';
  const duplicatesRemoved = Number.isFinite(job?.duplicatesRemoved) ? job.duplicatesRemoved : '—';
  const taskActive = job && ACTIVE_STATES.has(job.status);
  const taskStatusLabel = job?.networkStatus || networkStatus || job?.status || 'Idle';

  if (!licenseActive || view === 'activation') {
    return (
      <section className="mx-auto max-w-2xl rounded-xl border bg-white p-6 shadow-sm">
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-700">Email Sorter Pro Max</p>
        <h2 className="mt-2 text-2xl font-bold">Email Sorter Pro Max License Activation</h2>
        <p className="mt-4 rounded-lg bg-blue-50 p-4 text-sm text-blue-900">
          Need a license key? Contact the Global Admin to obtain your Email Sorter Pro Max activation key.
        </p>
        <p className="mt-3 text-sm text-gray-600">
          Contact Global Admin for a License Key through your InboxGuaranteed administrator or your organization’s account-management support channel.
        </p>
        <button type="button" onClick={() => setContactInfoVisible(true)} className="mt-3 rounded border border-blue-300 px-3 py-2 text-sm font-medium text-blue-800">
          Contact Global Admin for a License Key
        </button>
        {contactInfoVisible && <p role="status" className="mt-2 text-sm text-gray-700">No Global Admin contact address is configured in this application. Please contact your InboxGuaranteed administrator through your organization’s existing account-management channel.</p>}
        <form className="mt-6 space-y-3" onSubmit={activateLicense}>
          <label className="block text-sm font-medium" htmlFor="sorter-license-key">Enter One-Time Sorter License Key</label>
          <input
            id="sorter-license-key"
            autoComplete="off"
            value={licenseKey}
            onChange={(event) => setLicenseKey(event.target.value)}
            className="w-full rounded-lg border px-3 py-2 font-mono"
            placeholder="Paste your license key"
          />
          <button disabled={activationBusy || !licenseKey.trim()} className="rounded-lg bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
            {activationBusy ? 'Validating…' : 'Activate Sorter License'}
          </button>
        </form>
        {licenseActive && <button onClick={() => setView('dashboard')} className="mt-3 rounded border px-4 py-2 text-sm">Back to Email Sorter</button>}
        {licenseError && <p role="alert" className="mt-3 text-sm text-red-700">{licenseError}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      </section>
    );
  }

  if (view === 'cache') {
    return (
      <section className="rounded-xl border bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-xl font-bold">Learned Cache</h2><p className="text-sm text-gray-600">Per-user MX lookup results; entries expire automatically after 24 hours.</p></div>
          <div className="flex gap-2">
            <input aria-label="Search cache" value={cacheSearch} onChange={(event) => setCacheSearch(event.target.value)} placeholder="Search domain" className="rounded border px-3 py-2" />
            <button onClick={() => setView('dashboard')} className="rounded border px-3 py-2">Back</button>
            <button disabled={!selectedCacheIds.length || cacheRefreshing} onClick={refreshSelectedCache} className="rounded border px-3 py-2 disabled:opacity-40">{cacheRefreshing ? 'Refreshing…' : 'Refresh Selected'}</button>
            <button onClick={clearCache} className="rounded border border-red-300 px-3 py-2 text-red-700">Clear Cache</button>
          </div>
        </div>
        {(error || notice) && <p role={error ? 'alert' : 'status'} className={`mt-3 rounded p-3 text-sm ${error ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-900'}`}>{error || notice}</p>}
        <div className="mt-4 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b"><th className="p-2">Select</th><th className="p-2">Domain</th><th className="p-2">Provider</th><th className="p-2">MX status</th><th className="p-2">Checked</th><th className="p-2">Action</th></tr></thead>
            <tbody>{cache.filter((entry) => entry.domain.includes(cacheSearch.toLowerCase())).map((entry) => (
              <tr className="border-b" key={entry._id}>
                <td className="p-2"><input type="checkbox" aria-label={`Select ${entry.domain}`} checked={selectedCacheIds.includes(entry._id)} onChange={(event) => setSelectedCacheIds((ids) => event.target.checked ? [...ids, entry._id] : ids.filter((id) => id !== entry._id))} /></td>
                <td className="p-2">{entry.domain}</td><td className="p-2">{entry.provider || 'Unknown'}</td><td className="p-2">{entry.dnsStatus}</td>
                <td className="p-2">{new Date(entry.checkedAt).toLocaleString()}</td>
                <td className="p-2"><button onClick={async () => { try { await requestWithRecovery((timeout) => axios.delete(`/sorter/cache/${entry._id}`, { timeout })); setCache((items) => items.filter((item) => item._id !== entry._id)); } catch (requestError) { setError(requestError.response?.data?.error || requestError.message || 'Unable to delete cache entry.'); } }} className="text-red-700">Delete</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>
    );
  }

  if (view === 'results') {
    return (
      <section className="rounded-xl border bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-xl font-bold">{selectedProvider || 'Zimbra Judge'} results</h2><p className="text-sm text-gray-600">{resultsPagination.total} detailed records · page {resultsPagination.page} of {resultsPagination.totalPages || 1} · {selectedResultIds.length} selected</p></div>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => downloadProvider('csv', selectedProvider)} className="rounded border px-3 py-2">Export CSV</button>
            <button onClick={() => downloadProvider('txt', selectedProvider)} className="rounded border px-3 py-2">Export TXT</button>
            <button disabled={refreshing} onClick={reloadSorter} className="rounded border px-3 py-2 disabled:opacity-50">{refreshing ? 'Reloading…' : 'Reload Email Sorter Pro'}</button>
            <button disabled={refreshing} onClick={() => openProvider(selectedProvider, resultsPagination.page || 1, selectedProvider === 'Zimbra Judge')} className="rounded border px-3 py-2 disabled:opacity-50">{refreshing ? 'Reloading…' : 'Reload List'}</button>
            <button onClick={() => setView('dashboard')} className="rounded border px-3 py-2">Back</button>
          </div>
        </div>
        {selectedProvider === 'Zimbra Judge' && <p className="mt-3 rounded bg-yellow-50 p-3 text-sm text-yellow-900">Only MX hostnames explicitly containing “zimbra” are shown as probable evidence; this does not prove mailbox hosting or mailbox existence.</p>}
        <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); openProvider(selectedProvider, 1, selectedProvider === 'Zimbra Judge'); }}>
          <label className="flex flex-col gap-1 text-sm">Search records
            <input value={resultSearch} onChange={(event) => setResultSearch(event.target.value)} placeholder="Email, domain, evidence…" className="rounded border px-3 py-2" />
          </label>
          <label className="flex flex-col gap-1 text-sm">Classification status
            <select value={resultStatus} onChange={(event) => {
              const status = event.target.value;
              setResultStatus(status);
              openProvider(selectedProvider, 1, selectedProvider === 'Zimbra Judge', job?._id, { status });
            }} className="rounded border px-3 py-2">
              <option value="">All statuses</option>
              <option value="Classified">Classified</option>
              <option value="Unknown">Unclassified</option>
              <option value="Invalid">Invalid</option>
              <option value="Pending">Pending</option>
            </select>
          </label>
          <button className="rounded bg-slate-800 px-3 py-2 text-sm text-white">Search</button>
          <button type="button" onClick={() => {
            setResultSearch('');
            setResultStatus('');
            openProvider(selectedProvider, 1, selectedProvider === 'Zimbra Judge', job?._id, { search: '', status: '' });
          }} className="rounded border px-3 py-2 text-sm">Clear filters</button>
        </form>
        {(error || notice) && <div role={error ? 'alert' : 'status'} className={`mt-3 rounded-lg p-3 text-sm ${error ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-900'}`}>{error || notice}</div>}
        {results.length === 0 ? <p className="py-12 text-center text-gray-500">No matching addresses found for this provider.</p> : (
          <div className="mt-4 overflow-auto">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b">
                  <th className="p-2"><input type="checkbox" aria-label="Select all records on this page" checked={results.length > 0 && results.every((item) => selectedResultIds.includes(item._id))} onChange={(event) => toggleVisibleSelection(event.target.checked)} /></th>
                  {[
                    ['originalEmail', 'Email address'],
                    ['domain', 'Domain'],
                    ['provider', 'Provider'],
                    ['providerCategory', 'Provider category'],
                    ['status', 'Classification'],
                    ['confidence', 'Confidence'],
                    ['dnsStatus', 'DNS status'],
                  ].map(([field, label]) => (
                    <th className="p-2" key={field}>
                      <button type="button" onClick={() => changeResultSort(field)} className="font-semibold">{label}{sortBy === field ? (sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}</button>
                    </th>
                  ))}
                  <th className="p-2">Details</th>
                </tr>
              </thead>
              <tbody>{results.map((result) => (
                <Fragment key={result._id}>
                  <tr className="border-b">
                    <td className="p-2"><input type="checkbox" aria-label={`Select ${result.originalEmail}`} checked={selectedResultIds.includes(result._id)} onChange={(event) => setSelectedResultIds((current) => event.target.checked ? [...current, result._id] : current.filter((id) => id !== result._id))} /></td>
                    <td className="p-2">{result.originalEmail}</td>
                    <td className="p-2">{result.domain || '—'}</td>
                    <td className="p-2">{result.provider || 'Unknown'}</td>
                    <td className="p-2">{result.providerCategory || '—'}</td>
                    <td className="p-2">{result.status}</td>
                    <td className="p-2">{result.confidence}</td>
                    <td className="p-2">{result.dnsStatus}</td>
                    <td className="p-2"><button type="button" onClick={() => setExpandedResultId((current) => current === result._id ? '' : result._id)} className="text-blue-700">{expandedResultId === result._id ? 'Hide' : 'View'}</button></td>
                  </tr>
                  {expandedResultId === result._id && (
                    <tr key={`${result._id}-details`} className="border-b bg-slate-50">
                      <td colSpan="9" className="p-3">
                        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(result, null, 2)}</pre>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}</tbody>
            </table>
          </div>
        )}
        {resultsPagination.totalPages > 1 && <div className="mt-4 flex justify-center gap-3"><button disabled={resultsPagination.page <= 1} onClick={() => openProvider(selectedProvider, resultsPagination.page - 1, selectedProvider === 'Zimbra Judge')} className="rounded border px-3 py-1 disabled:opacity-40">Previous</button><span className="py-1">{resultsPagination.page} / {resultsPagination.totalPages}</span><button disabled={resultsPagination.page >= resultsPagination.totalPages} onClick={() => openProvider(selectedProvider, resultsPagination.page + 1, selectedProvider === 'Zimbra Judge')} className="rounded border px-3 py-1 disabled:opacity-40">Next</button></div>}
      </section>
    );
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-wide text-blue-700">EMAIL SORTER PRO MAX</p><h2 className="text-2xl font-bold">Email provider sorting</h2></div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-sm text-green-700">License active · {license?.licenseType || 'Lifetime'}</div>
          <button type="button" disabled={refreshing} onClick={reloadSorter} className="rounded border px-3 py-2 text-sm disabled:opacity-50">{refreshing ? 'Reloading…' : 'Reload Email Sorter Pro'}</button>
        </div>
      </header>

      <section className="flex flex-wrap gap-2 rounded-xl border bg-white p-3 shadow-sm">
        <button disabled={importBusy} onClick={() => fileInputRef.current?.click()} className="rounded bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-50">Open Email List</button>
        <input ref={fileInputRef} type="file" accept=".txt,.csv,text/plain,text/csv" multiple hidden onChange={importFiles} />
        <button disabled={importBusy || !paste.trim()} onClick={importPastedList} className="rounded bg-green-700 px-3 py-2 text-sm text-white disabled:opacity-50">Start Task</button>
        <button disabled={!job?._id || exporting} onClick={() => setExportDialogOpen(true)} className="rounded border px-3 py-2 text-sm disabled:opacity-50">Save List</button>
        <button disabled={!job?._id || importBusy || ['Queued', 'Processing', 'Pause Requested', 'Cancellation Requested'].includes(job?.status)} onClick={clearJob} className="rounded border px-3 py-2 text-sm disabled:opacity-50">Clear All</button>
        <button onClick={openCache} className="rounded border px-3 py-2 text-sm">Learned Cache</button>
        <button onClick={() => setView('activation')} className="rounded border px-3 py-2 text-sm">Register</button>
        <button onClick={() => setView('activation')} className="rounded border px-3 py-2 text-sm">Buy Now</button>
        <button disabled={!taskActive || importBusy} onClick={() => controlJob('cancel')} className="rounded border border-red-300 px-3 py-2 text-sm text-red-700 disabled:opacity-40">Cancel Task</button>
        <button onClick={() => openProvider('Zimbra Judge', 1, true)} className="rounded border px-3 py-2 text-sm">Zimbra Judge</button>
        {job?.status === 'Processing' && <button onClick={() => controlJob('pause')} className="rounded border px-3 py-2 text-sm">Pause</button>}
        {job?.status === 'Pending' && job.total > 0 && !importBusy && <button onClick={() => startJob(job)} className="rounded border px-3 py-2 text-sm">Start Saved Task</button>}
        {['Paused', 'Failed', 'Partially Completed'].includes(job?.status) && <button onClick={() => controlJob('resume')} className="rounded border px-3 py-2 text-sm">Resume</button>}
      </section>

      {(error || notice || importProgress || networkStatus) && <div role={networkStatus ? 'status' : undefined} className={`rounded-lg p-3 text-sm ${error ? 'bg-red-50 text-red-800' : networkStatus ? 'bg-amber-50 text-amber-900' : 'bg-blue-50 text-blue-900'}`}>{networkStatus ? `${networkStatus} · saved task results are preserved.` : error || notice || importProgress}</div>}
      {importBusy && <p className="text-sm text-gray-600">{importProgress || 'Importing and saving list…'}</p>}
      <section className="rounded-xl border bg-white p-4 shadow-sm">
        <label htmlFor="sorter-paste" className="mb-2 block text-sm font-semibold">Paste email addresses</label>
        <textarea id="sorter-paste" value={paste} onChange={(event) => setPaste(event.target.value)} placeholder="Paste one or more email addresses" className="min-h-24 w-full rounded-lg border p-3" />
      </section>

      <section className="rounded-xl border bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="font-bold">Provider catalogue</h3><p className="text-xs text-gray-500">{providerCatalogue.length} provider categories; counts reflect this task’s classified results.</p></div>
          <input aria-label="Search providers" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search providers" className="rounded border px-3 py-2 text-sm" />
        </div>
        <div className="max-h-[34rem] divide-y overflow-auto">
          {providerCatalogue.map((provider) => (
            <div key={provider.name} className="flex items-center justify-between gap-3 py-2">
              <div className="flex min-w-0 items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 text-xs font-bold text-blue-800">{provider.name.slice(0, 2).toUpperCase()}</span><div><div className="font-medium">{provider.name}</div><div className="text-xs text-gray-500">{provider.category}</div></div></div>
              <div className="flex items-center gap-4"><span className="text-sm text-gray-600">{ACTIVE_STATES.has(job?.status) ? (job?.providerCounts?.[provider.name] || 0) : (providerCounts[provider.name]?.count ?? job?.providerCounts?.[provider.name] ?? 0)}</span><button onClick={() => openProvider(provider.name)} className="rounded border px-3 py-1.5 text-xs">Open List</button></div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border bg-slate-900 p-4 text-sm text-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><strong>File:</strong> {job?.filename || 'No Filename'} · <strong>Task:</strong> {taskStatusLabel}</div><div>{job?.processed || 0} / {job?.total || 0} ({progress}%)</div></div>
        <div className="mt-3 h-2 overflow-hidden rounded bg-slate-600"><div className="h-full bg-green-400 transition-all" style={{ width: `${progress}%` }} /></div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-200">
          <span>Imported: {importedCount}</span><span>Duplicates removed: {duplicatesRemoved}</span><span>Unique to process: {job?.total || 0}</span><span>Processed: {job?.processed || 0}</span><span>Classified: {job?.classified || 0}</span><span>Unidentified: {job?.unidentified || 0}</span><span>Invalid: {job?.invalid || 0}</span><span>Failed DNS: {job?.failedLookups || 0}</span>
        </div>
        {jobs.length > 1 && <label className="mt-4 block text-xs text-slate-200">Saved task <select value={job?._id || ''} onChange={(event) => setJob(jobs.find((item) => item._id === event.target.value) || null)} className="ml-2 rounded px-2 py-1 text-slate-900">{jobs.map((item) => <option key={item._id} value={item._id}>{item.filename || 'Email list'} — {item.status}</option>)}</select></label>}
      </section>

      {exportDialogOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="presentation">
          <form onSubmit={exportAllProviders} role="dialog" aria-modal="true" aria-labelledby="sorter-export-title" className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl">
            <div>
              <h3 id="sorter-export-title" className="text-lg font-bold">Save all provider lists</h3>
              <p className="mt-1 text-sm text-gray-600">Choose one format. Each non-empty provider will be saved as a separate file containing email addresses only.</p>
            </div>
            <label className="flex items-start gap-3 rounded border p-3">
              <input type="radio" name="sorter-export-format" value="csv" checked={exportFormat === 'csv'} onChange={() => setExportFormat('csv')} />
              <span><strong>Export all provider lists as CSV</strong><span className="block text-xs text-gray-500">One email address per row; no header or metadata.</span></span>
            </label>
            <label className="flex items-start gap-3 rounded border p-3">
              <input type="radio" name="sorter-export-format" value="txt" checked={exportFormat === 'txt'} onChange={() => setExportFormat('txt')} />
              <span><strong>Export all provider lists as TXT</strong><span className="block text-xs text-gray-500">One email address per line.</span></span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={exporting} onClick={() => setExportDialogOpen(false)} className="rounded border px-3 py-2 text-sm">Cancel</button>
              <button disabled={exporting} className="rounded bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{exporting ? 'Exporting…' : 'Choose Folder & Export'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
