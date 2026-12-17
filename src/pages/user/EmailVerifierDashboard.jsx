import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from '../../utils/apiClient';
import { refreshApplicationLicenseStatus, subscribeApplicationLicenseStatus } from '../../utils/licenseState';
import { createClientRequestId, withNetworkRetry } from '../../utils/networkRetry';
import {
  clearPersistentImportFiles,
  loadPersistentImportFiles,
  savePersistentImportFiles,
  savePersistentImportProgress,
} from '../../utils/persistentImportFiles';

const EMAIL_PATTERN = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/gi;
const ACTIVE_STATES = new Set(['Pending', 'Queued', 'Processing', 'Pause Requested', 'Cancellation Requested']);

function extractAddressCandidates(value) {
  const text = String(value || '').replace(/\s*@\s*/g, '@');
  const matches = text.match(EMAIL_PATTERN) || [];
  const loose = text.split(/[\s,;]+/).filter((part) => part.includes('@'));
  return [...matches, ...loose.filter((part) => !matches.some((match) => match.toLowerCase() === part.toLowerCase()))]
    .map((part) => part.replace(/^[<("'`]+|[>"),;:'`]+$/g, '').trim())
    .filter(Boolean);
}

async function streamFileInBatches(file, onBatch) {
  const deliver = async (text) => {
    const addresses = extractAddressCandidates(text);
    for (let index = 0; index < addresses.length; index += 250) {
      await onBatch(addresses.slice(index, index + 250));
    }
    return addresses.length;
  };

  if (typeof file.stream !== 'function') return deliver(await file.text());

  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    if (buffer.length > 1024) {
      const safeBoundary = buffer.length - 320;
      const boundary = Math.max(
        buffer.lastIndexOf('\n', safeBoundary),
        buffer.lastIndexOf('\r', safeBoundary),
        buffer.lastIndexOf(',', safeBoundary),
        buffer.lastIndexOf(';', safeBoundary),
        buffer.lastIndexOf(' ', safeBoundary),
        buffer.lastIndexOf('\t', safeBoundary),
      );
      if (boundary >= 0) {
        total += await deliver(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 1);
      }
    }
  }
  buffer += decoder.decode();
  total += await deliver(buffer);
  return total;
}

async function uploadPersistentFile(job, file, fileIndex, nextBatchIndex, requestWithRecovery) {
  let batchIndex = 0;
  return streamFileInBatches(file, async (emails) => {
    const currentBatchIndex = batchIndex;
    batchIndex += 1;
    if (currentBatchIndex < nextBatchIndex) return;
    const batchId = `${job._id}:${fileIndex}:${currentBatchIndex}`;
    await requestWithRecovery((timeout) => axios.post(
      `/email-verifier/jobs/${job._id}/records`,
      { records: emails.map((email) => ({ email, source: file.name })), batchId },
      { timeout },
    ));
    await savePersistentImportProgress('verifier', job._id, fileIndex, currentBatchIndex + 1);
  });
}

export default function EmailVerifierDashboard() {
  const fileInputRef = useRef(null);
  const recoveringJobRef = useRef(false);
  const activeImportJobsRef = useRef(new Set());
  const [license, setLicense] = useState(null);
  const [licenseActive, setLicenseActive] = useState(false);
  const [licenseKey, setLicenseKey] = useState('');
  const [licenseError, setLicenseError] = useState('');
  const [contactMessageVisible, setContactMessageVisible] = useState(false);
  const [sendingIpStatus, setSendingIpStatus] = useState('Loading');
  const [sendingIp, setSendingIp] = useState(null);
  const [networkDiagnostics, setNetworkDiagnostics] = useState(null);
  const [networkDiagnosticsError, setNetworkDiagnosticsError] = useState('');
  const [checkingNetwork, setCheckingNetwork] = useState(false);
  const [jobs, setJobs] = useState([]);
  const [job, setJob] = useState(null);
  const [results, setResults] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 0, total: 0 });
  const [paste, setPaste] = useState('');
  const [singleEmail, setSingleEmail] = useState('');
  const [concurrency, setConcurrency] = useState(2);
  const [delayMs, setDelayMs] = useState(250);
  const [maxRetryAttempts, setMaxRetryAttempts] = useState(3);
  const [retryDelayMs, setRetryDelayMs] = useState(500);
  const [requestRetryAttempts, setRequestRetryAttempts] = useState(3);
  const [requestRetryDelayMs, setRequestRetryDelayMs] = useState(500);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [networkStatus, setNetworkStatus] = useState('');
  const [exportingFormat, setExportingFormat] = useState('');
  const exportInProgressRef = useRef(false);

  const requestWithRecovery = useCallback((request) => withNetworkRetry(request, {
    maxRetries: requestRetryAttempts,
    baseDelayMs: requestRetryDelayMs,
    onStatus: setNetworkStatus,
  }), [requestRetryAttempts, requestRetryDelayMs]);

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

  const loadJobs = useCallback(async () => {
    const response = await requestWithRecovery((timeout) => axios.get('/email-verifier/jobs', { timeout }));
    const loadedJobs = response.data.jobs || [];
    setJobs(loadedJobs);
    setJob((current) => loadedJobs.find((item) => item._id === current?._id && ACTIVE_STATES.has(item.status))
      || loadedJobs.find((item) => ACTIVE_STATES.has(item.status))
      || loadedJobs.find((item) => item.status === 'Paused' && item.networkStatus === 'Reconnecting')
      || loadedJobs.find((item) => item._id === current?._id)
      || loadedJobs[0]
      || null);
    return loadedJobs;
  }, [requestWithRecovery]);

  const loadResults = useCallback(async (jobId, resultPage = 1) => {
    if (!jobId) {
      setResults([]);
      setPagination({ page: 1, totalPages: 0, total: 0 });
      return;
    }
    const response = await requestWithRecovery((timeout) => axios.get(
      `/email-verifier/jobs/${jobId}/results?page=${resultPage}&limit=100`,
      { timeout },
    ));
    setResults(response.data.results || []);
    setPagination(response.data.pagination || { page: 1, totalPages: 0, total: 0 });
  }, [requestWithRecovery]);

  useEffect(() => {
    let active = true;
    Promise.all([
      requestWithRecovery((timeout) => axios.get('/email-verifier/license', { timeout })),
      requestWithRecovery((timeout) => axios.get('/composition/sending-ip', { timeout })).catch(() => ({ data: { status: 'Unavailable' } })),
    ]).then(([licenseResponse, ipResponse]) => {
      if (!active) return;
      setLicense(licenseResponse.data.license || null);
      setLicenseActive(Boolean(licenseResponse.data.active));
      setSendingIpStatus(ipResponse.data.status || 'Not Registered');
      setSendingIp(ipResponse.data.ip || null);
    }).catch((requestError) => {
      if (active) setError(requestError.response?.data?.error || requestError.message || 'Unable to load verifier status.');
    });
    return () => { active = false; };
  }, [requestWithRecovery]);

  useEffect(() => subscribeApplicationLicenseStatus((status) => {
    if (status?.globalActive || status?.features?.verifier?.active) setLicenseActive(true);
    else if (status) setLicenseActive(false);
  }), []);

  useEffect(() => {
    if (!licenseActive) return;
    loadJobs().catch((requestError) => setError(requestError.response?.data?.error || requestError.message || 'Unable to load verification history.'));
  }, [licenseActive, loadJobs]);

  useEffect(() => {
    if (!licenseActive) return undefined;
    const resumeRecoveredJob = async (availableJobs) => {
      if (recoveringJobRef.current) return;
      recoveringJobRef.current = true;
      try {
        for (const candidate of availableJobs) {
          if (candidate.status !== 'Pending' || activeImportJobsRef.current.has(candidate._id)) continue;
          const savedImport = await loadPersistentImportFiles('verifier', candidate._id);
          if (!savedImport) continue;
          activeImportJobsRef.current.add(candidate._id);
          try {
            setNetworkStatus('Resuming');
            for (let index = 0; index < savedImport.files.length; index += 1) {
              const savedFile = savedImport.files[index];
              await uploadPersistentFile(candidate, savedFile.file, index, savedFile.nextBatchIndex || 0, requestWithRecovery);
            }
            await clearPersistentImportFiles('verifier', candidate._id);
            const started = await requestWithRecovery((timeout) => axios.post(
              `/email-verifier/jobs/${candidate._id}/start`,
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
        setNetworkStatus('Resuming');
        const response = await requestWithRecovery((timeout) => axios.post(
          `/email-verifier/jobs/${recovered._id}/start`,
          {},
          { timeout },
        ));
        setJob(response.data.job);
        setJobs((current) => current.map((item) => item._id === recovered._id ? response.data.job : item));
        setNetworkStatus('');
      } catch (requestError) {
        setNetworkStatus('Network Interrupted');
        setError(requestError.response?.data?.error || requestError.message || 'Unable to resume the saved verification job.');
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
        setError(requestError.response?.data?.error || requestError.message || 'Unable to load saved verification jobs.');
      }
    };
    const onOnline = () => { recoverWhenOnline(); };
    window.addEventListener('online', onOnline);
    if (navigator.onLine !== false) resumeRecoveredJob(jobs);
    return () => window.removeEventListener('online', onOnline);
  }, [jobs, licenseActive, loadJobs, requestWithRecovery]);

  useEffect(() => {
    if (!licenseActive || !job?._id) return;
    loadResults(job._id, page).catch((requestError) => setError(requestError.response?.data?.error || requestError.message || 'Unable to load verification results.'));
  }, [job?._id, page, licenseActive, loadResults]);

  useEffect(() => {
    if (!job?._id || !ACTIVE_STATES.has(job.status)) return undefined;
    let stopped = false;
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const response = await requestWithRecovery((timeout) => axios.get(`/email-verifier/jobs/${job._id}`, { timeout }));
        if (stopped) return;
        setNetworkStatus(response.data.job.networkStatus || '');
        setJob(response.data.job);
        setJobs((current) => current.map((item) => item._id === job._id ? response.data.job : item));
        if (response.data.job.processed !== job.processed) {
          loadResults(job._id, page).catch((requestError) => {
            if (!stopped) setError(requestError.response?.data?.error || requestError.message || 'Unable to refresh results.');
          });
        }
      } catch (requestError) {
        if (!stopped) {
          setNetworkStatus('Network Interrupted');
          setError(requestError.response?.data?.error || requestError.message || 'Unable to refresh verification progress. Saved results are safe; reconnecting will restore this job.');
        }
      } finally {
        polling = false;
      }
    }, 1200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [job?._id, job?.status, job?.processed, page, loadResults, requestWithRecovery]);

  const activateLicense = async (event) => {
    event.preventDefault();
    setBusy(true);
    setLicenseError('');
    try {
      const response = await requestWithRecovery((timeout) => axios.post(
        '/email-verifier/license/redeem',
        { key: licenseKey.trim() },
        { timeout },
      ));
      setLicense(response.data.license);
      setLicenseActive(true);
      setLicenseKey('');
      setNotice(response.data.message || 'Advanced Email Verifier lifetime license activated.');
      await refreshApplicationLicenseStatus();
    } catch (requestError) {
      setLicenseError(requestError.response?.data?.error || 'Unable to validate verifier license.');
    } finally {
      setBusy(false);
    }
  };

  const createJob = async (filename) => {
    const clientRequestId = createClientRequestId();
    const response = await requestWithRecovery((timeout) => axios.post('/email-verifier/jobs', {
      filename,
      concurrency: Number(concurrency),
      delayMs: Number(delayMs),
      maxRetryAttempts: Number(maxRetryAttempts),
      retryDelayMs: Number(retryDelayMs),
      clientRequestId,
    }, { timeout }));
    const created = response.data.job;
    setJob(created);
    setJobs((current) => [created, ...current.filter((item) => item._id !== created._id)]);
    setPage(1);
    return created;
  };

  const uploadToJob = async (targetJob, addresses, source) => {
    const uniqueBatch = [];
    const sendBatch = async (records) => {
      const batchId = createClientRequestId();
      await requestWithRecovery((timeout) => axios.post(
        `/email-verifier/jobs/${targetJob._id}/records`,
        { records, batchId },
        { timeout },
      ));
    };
    for (let index = 0; index < addresses.length; index += 250) {
      uniqueBatch.push(...addresses.slice(index, index + 250).map((email) => ({ email, source })));
      while (uniqueBatch.length >= 250) {
        await sendBatch(uniqueBatch.splice(0, 250));
      }
    }
    if (uniqueBatch.length) await sendBatch(uniqueBatch);
  };

  const startJob = async (targetJob) => {
    const response = await requestWithRecovery((timeout) => axios.post(`/email-verifier/jobs/${targetJob._id}/start`, {}, { timeout }));
    setJob(response.data.job);
    setJobs((current) => current.map((item) => item._id === targetJob._id ? response.data.job : item));
    setNetworkStatus('');
    setNotice('Verification started. Progress and results are saved automatically.');
  };

  const verifySingle = async (event) => {
    event.preventDefault();
    if (!singleEmail.trim()) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const clientRequestId = createClientRequestId();
      const response = await requestWithRecovery((timeout) => axios.post(
        '/email-verifier/verify',
        { email: singleEmail.trim(), clientRequestId },
        { timeout },
      ));
      setSingleEmail('');
      const started = response.data.job;
      setJob(started);
      setJobs((current) => [started, ...current.filter((item) => item._id !== started._id)]);
      setNotice('Single-address verification started. Progress and results are saved automatically.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to start single verification.');
    } finally {
      setBusy(false);
    }
  };

  const checkVerifierNetwork = async () => {
    setCheckingNetwork(true);
    setNetworkDiagnosticsError('');
    try {
      const response = await requestWithRecovery((timeout) => axios.get('/email-verifier/network-diagnostics', { timeout }));
      setNetworkDiagnostics(response.data.diagnostics || null);
      return response.data.diagnostics || null;
    } catch (requestError) {
      const message = requestError.response?.data?.error || requestError.message || 'Unable to verify verifier service egress.';
      setNetworkDiagnosticsError(message);
      return null;
    } finally {
      setCheckingNetwork(false);
    }
  };

  const reloadVerifier = async () => {
    setRefreshing(true);
    setError('');
    setNotice('');
    try {
      const [licenseResponse, ipResult] = await Promise.all([
        requestWithRecovery((timeout) => axios.get('/email-verifier/license', { timeout })),
        requestWithRecovery((timeout) => axios.get('/composition/sending-ip', { timeout })).catch(() => null),
      ]);
      setLicense(licenseResponse.data.license || null);
      setLicenseActive(Boolean(licenseResponse.data.active));
      setSendingIpStatus(ipResult?.data?.status || 'Unavailable');
      setSendingIp(ipResult?.data?.ip || null);

      if (!licenseResponse.data.active) {
        setNotice('Verifier status refreshed. An active license is required to load verification history.');
        return;
      }

      await checkVerifierNetwork();
      const loadedJobs = await loadJobs();
      const selectedJob = loadedJobs.find((item) => ACTIVE_STATES.has(item.status))
        || loadedJobs.find((item) => item._id === job?._id)
        || loadedJobs[0]
        || null;
      let latestJob = selectedJob;
      if (selectedJob?._id) {
        const latestResponse = await requestWithRecovery((timeout) => axios.get(`/email-verifier/jobs/${selectedJob._id}`, { timeout }));
        latestJob = latestResponse.data.job;
        setJob(latestJob);
        setJobs((current) => current.map((item) => item._id === latestJob._id ? latestJob : item));
      } else {
        setJob(null);
      }
      setNetworkStatus(latestJob?.networkStatus || '');
      await loadResults(latestJob?._id, page);
      setNotice(ipResult
        ? 'Advanced Email Verifier refreshed from the latest saved data. Network diagnostic status is shown separately.'
        : 'Verifier data refreshed; Sending IP status is currently unavailable.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to reload verifier data.');
    } finally {
      setRefreshing(false);
    }
  };

  const startBulk = async (addresses, filename, source) => {
    if (!addresses.length) {
      setError('No email addresses were found in that input.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const targetJob = await createJob(filename);
      await uploadToJob(targetJob, addresses, source);
      await startJob(targetJob);
      setPaste('');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to import verification list.');
    } finally {
      setBusy(false);
    }
  };

  const importFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const unsupported = files.find((file) => !/\.(txt|csv)$/i.test(file.name));
    if (unsupported) {
      setError('Only CSV and TXT files are supported.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    let targetJobId = null;
    try {
      const targetJob = await createJob(files.map((file) => file.name).join(', '));
      targetJobId = targetJob._id;
      activeImportJobsRef.current.add(targetJob._id);
      await savePersistentImportFiles('verifier', targetJob._id, files);
      let totalAddresses = 0;
      const savedImport = await loadPersistentImportFiles('verifier', targetJob._id);
      for (let index = 0; index < files.length; index += 1) {
        const savedFile = savedImport.files[index];
        totalAddresses += await uploadPersistentFile(
          targetJob,
          savedFile.file,
          index,
          savedFile.nextBatchIndex || 0,
          requestWithRecovery,
        );
      }
      if (!totalAddresses) {
        await clearPersistentImportFiles('verifier', targetJob._id);
        throw new Error('No email addresses were found in the selected files.');
      }
      await clearPersistentImportFiles('verifier', targetJob._id);
      await startJob(targetJob);
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to import selected files.');
    } finally {
      if (targetJobId) activeImportJobsRef.current.delete(targetJobId);
      setBusy(false);
    }
  };

  const runAction = async (action) => {
    if (!job?._id) return;
    try {
      const response = await requestWithRecovery((timeout) => axios.post(`/email-verifier/jobs/${job._id}/${action}`, {}, { timeout }));
      setJob(response.data.job);
      setJobs((current) => current.map((item) => item._id === job._id ? response.data.job : item));
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || `Unable to ${action} verification.`);
    }
  };

  const exportResults = async (format) => {
    if (!job?._id || job.status !== 'Completed' || exportInProgressRef.current) return;
    exportInProgressRef.current = true;
    setExportingFormat(format);
    setError('');
    setNotice('');
    let electronSession = null;
    let browserParentDirectory = null;
    let browserExportDirectory = null;
    let browserExportFolderName = '';
    let browserExportSucceeded = false;
    try {
      let destinationLabel = '';
      if (window.electronAPI?.chooseVerifierExportDirectory) {
        const selected = await window.electronAPI.chooseVerifierExportDirectory(format);
        if (selected.cancelled) return;
        electronSession = selected.exportId;
        destinationLabel = selected.directoryName;
      } else if (window.showDirectoryPicker) {
        browserParentDirectory = await window.showDirectoryPicker({ mode: 'readwrite' });
        const randomSuffix = window.crypto?.randomUUID?.() || Math.random().toString(36).slice(2, 10);
        browserExportFolderName = `Verifier Export ${new Date().toISOString().replace(/[:.]/g, '-')}-${randomSuffix}`;
        browserExportDirectory = await browserParentDirectory.getDirectoryHandle(browserExportFolderName, { create: true });
        destinationLabel = browserExportFolderName;
      } else {
        throw new Error('Folder export is not supported by this browser. Use InboxGuaranteed Desktop or a Chromium-based browser.');
      }

      const classifications = [
        { name: 'Valid' },
        { name: 'Invalid' },
        { name: 'Risky' },
      ];
      let exportedAddresses = 0;
      for (let index = 0; index < classifications.length; index += 1) {
        const { name } = classifications[index];
        const filename = `${name}.${format}`;
        setNotice(`Exporting ${index + 1} of 3: ${filename}…`);
        const baseUrl = (axios.defaults?.baseURL || window.location.origin).replace(/\/+$/, '');
        const url = `${baseUrl}/email-verifier/jobs/${job._id}/export?format=${format}&classification=${name}`;
        const authorization = axios.defaults?.headers?.common?.Authorization
          || (localStorage.getItem('token') ? `Bearer ${localStorage.getItem('token')}` : '');

        if (electronSession) {
          try {
            const result = await window.electronAPI.streamVerifierExportFile({
              exportId: electronSession,
              filename,
              url,
              authorization,
              expectedCount: null,
            });
            await window.electronAPI.finishVerifierExportFile({
              exportId: electronSession,
              filename,
              success: true,
            });
            exportedAddresses += result.count;
          } catch (fileError) {
            throw new Error(`${filename}: ${fileError.message || 'export failed'}`);
          }
          continue;
        }

        let writable;
        try {
          const fileHandle = await browserExportDirectory.getFileHandle(filename, { create: true });
          writable = await fileHandle.createWritable();
          const response = await fetch(url, {
            headers: authorization ? { Authorization: authorization } : {},
            credentials: 'include',
          });
          if (!response.ok || !response.body) {
            let responseText = await response.text().catch(() => '');
            try {
              responseText = JSON.parse(responseText).error || responseText;
            } catch {
              responseText = responseText || `Server returned HTTP ${response.status}.`;
            }
            throw new Error(responseText);
          }
          const expectedCount = Number(response.headers.get('x-export-count'));
          if (!Number.isSafeInteger(expectedCount) || expectedCount < 0) {
            throw new Error(`Invalid saved result count for ${name}: server reported ${response.headers.get('x-export-count') || 'invalid'}.`);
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
          if (exportedCount !== expectedCount) {
            throw new Error(`Export count mismatch for ${name}: expected ${expectedCount}, received ${exportedCount}.`);
          }
          await writable.close();
          exportedAddresses += exportedCount;
        } catch (fileError) {
          let cleanupWarning = '';
          if (writable) {
            try {
              await writable.abort();
            } catch (abortError) {
              cleanupWarning = ` (could not discard partial file: ${abortError.message || 'unknown error'})`;
            }
          }
          throw new Error(`${filename}: ${fileError.message || 'export failed'}${cleanupWarning}`);
        }
      }

      if (electronSession) {
        await window.electronAPI.closeVerifierExport({ exportId: electronSession, success: true });
        electronSession = null;
      }
      setNetworkStatus('');
      setNotice(`${format.toUpperCase()} export completed: all 3 files saved (${exportedAddresses} addresses) to ${destinationLabel}.`);
      browserExportSucceeded = true;
    } catch (requestError) {
      setNetworkStatus('');
      if (requestError.name !== 'AbortError') {
        setError(requestError.response?.data?.error || requestError.message || 'Unable to export verification results.');
      }
    } finally {
      if (electronSession) {
        try {
          await window.electronAPI.closeVerifierExport({ exportId: electronSession, success: false });
        } catch (cleanupError) {
          setError((current) => `${current || 'Export failed.'} Incomplete export cleanup failed: ${cleanupError.message || 'unknown error'}`);
        }
      }
      if (browserParentDirectory && browserExportFolderName && !browserExportSucceeded) {
        try {
          await browserParentDirectory.removeEntry(browserExportFolderName, { recursive: true });
        } catch (cleanupError) {
          setError((current) => `${current || 'Export failed.'} Incomplete export folder cleanup failed: ${cleanupError.message || 'unknown error'}`);
        }
      }
      exportInProgressRef.current = false;
      setExportingFormat('');
    }
  };

  const deleteJob = async () => {
    if (!job?._id || !window.confirm('Delete this verification job and its results?')) return;
    try {
      await requestWithRecovery((timeout) => axios.delete(`/email-verifier/jobs/${job._id}`, { timeout }));
      const remaining = jobs.filter((item) => item._id !== job._id);
      setJobs(remaining);
      setJob(remaining[0] || null);
      setResults([]);
      setNotice('Verification job deleted.');
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to delete verification job.');
    }
  };

  if (!licenseActive) {
    return (
      <section className="mx-auto max-w-2xl rounded-xl border bg-white p-6 shadow-sm">
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-700">Advanced Email Verifier</p>
        <h2 className="mt-2 text-2xl font-bold">Lifetime License Activation</h2>
        <p className="mt-4 rounded-lg bg-blue-50 p-4 text-sm text-blue-900">Contact Global Admin for a License Key through your InboxGuaranteed administrator or your organization’s account-management channel.</p>
        <button type="button" onClick={() => setContactMessageVisible(true)} className="mt-3 rounded border border-blue-300 px-3 py-2 text-sm text-blue-800">Contact Global Admin</button>
        {contactMessageVisible && <p role="status" className="mt-2 text-sm text-gray-700">No Global Admin contact address is configured here. Contact your InboxGuaranteed administrator through your organization’s existing account-management channel.</p>}
        <form onSubmit={activateLicense} className="mt-5 space-y-3">
          <label htmlFor="verifier-license-key" className="block text-sm font-medium">Enter one-time license key</label>
          <input id="verifier-license-key" autoComplete="off" value={licenseKey} onChange={(event) => setLicenseKey(event.target.value)} className="w-full rounded border px-3 py-2 font-mono" />
          <button disabled={busy || !licenseKey.trim()} className="rounded bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? 'Validating…' : 'Activate Lifetime License'}</button>
        </form>
        {license && <p className="mt-3 text-sm text-gray-600">Previous license status: {license.status}</p>}
        {licenseError && <p role="alert" className="mt-3 text-sm text-red-700">{licenseError}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      </section>
    );
  }

  const progress = job?.total ? Math.min(100, Math.round((job.processed / job.total) * 100)) : 0;
  const importedCount = Number.isFinite(job?.imported) ? job.imported : '—';
  const duplicatesRemoved = Number.isFinite(job?.duplicatesRemoved) ? job.duplicatesRemoved : '—';
  const active = Boolean(job && ACTIVE_STATES.has(job.status));
  const remaining = Math.max(0, (job?.total || 0) - (job?.processed || 0));
  const taskStatusLabel = job?.networkStatus || networkStatus || job?.status || 'Idle';

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-wide text-blue-700">ADVANCED EMAIL VERIFIER</p><h2 className="text-2xl font-bold">Email verification</h2></div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-sm text-green-700">License active · {license?.licenseType || 'Lifetime'}</div>
          <button type="button" onClick={reloadVerifier} disabled={refreshing} className="rounded border px-3 py-2 text-sm disabled:opacity-50">
            {refreshing ? 'Reloading…' : 'Reload Advanced Email Verifier'}
          </button>
        </div>
      </header>

      <section className="rounded-xl border bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-bold">Verification Diagnostics</h3>
            <p className="mt-1 text-xs text-gray-600">Mailbox checks use DNS evidence. SMTP recipient probing and message delivery are not performed.</p>
          </div>
          <button type="button" onClick={checkVerifierNetwork} disabled={checkingNetwork} className="rounded border px-3 py-2 text-sm disabled:opacity-50">
            {checkingNetwork ? 'Checking egress…' : 'Check verifier egress IP'}
          </button>
        </div>
        <p className="mt-2 text-xs text-gray-600">Checking egress contacts api.ipify.org. It reports this verifier service’s HTTPS egress, not the user’s SMTP egress or the DNS resolver’s public egress.</p>
        {networkDiagnosticsError && <p role="alert" className="mt-2 text-sm text-amber-800">{networkDiagnosticsError} DNS/MX verification continues independently.</p>}
        <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 lg:grid-cols-4">
          <div className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Authorized Sending IP</div><div>{sendingIpStatus}{sendingIp ? ` · ${sendingIp}` : ''} · <Link className="underline" to="/settings/sending-ip">Manage</Link></div></div>
          <div className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Verifier HTTPS egress IP</div><div>{networkDiagnostics?.verifierHttpEgressIp || (networkDiagnosticsError ? 'Check failed' : 'Not checked')}</div></div>
          <div className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Egress / authorized IP match</div><div>{networkDiagnostics?.matchesAuthorizedSendingIp === true ? 'Matches' : networkDiagnostics?.matchesAuthorizedSendingIp === false ? 'Does not match' : 'Not determined'}</div></div>
          {[25, 465, 587, 2525].map((port) => <div key={port} className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Port {port}</div><div>Not Tested</div></div>)}
          <div className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Configured DNS resolver address(es)</div><div>{networkDiagnostics?.dnsResolverAddresses?.join(', ') || 'Not queried by diagnostic'}</div></div>
          <div className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Provider mailbox API</div><div>Not configured; no generic public mailbox-existence API</div></div>
          <div className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Catch-all</div><div>Unknown without reliable provider evidence</div></div>
          <div className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">Verification method</div><div>Syntax + DNS/MX</div></div>
        </div>
      </section>

      {(error || notice || networkStatus) && <p role={error ? 'alert' : 'status'} className={`rounded p-3 text-sm ${error ? 'bg-red-50 text-red-800' : networkStatus ? 'bg-amber-50 text-amber-900' : 'bg-blue-50 text-blue-900'}`}>{networkStatus ? `${networkStatus} · saved verification results are preserved.` : error || notice}</p>}

      <section className="grid gap-4 lg:grid-cols-2">
        <form onSubmit={verifySingle} className="space-y-3 rounded-xl border bg-white p-4 shadow-sm">
          <h3 className="font-bold">Single Email Verification</h3>
          <label htmlFor="single-email" className="sr-only">Email address</label>
          <div className="flex gap-2"><input id="single-email" type="text" value={singleEmail} onChange={(event) => setSingleEmail(event.target.value)} placeholder="name@example.com" className="min-w-0 flex-1 rounded border px-3 py-2" /><button disabled={busy || !singleEmail.trim()} className="rounded bg-blue-700 px-3 py-2 text-white disabled:opacity-50">Verify</button></div>
        </form>
        <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm">
          <h3 className="font-bold">Bulk Email Verification</h3>
          <textarea value={paste} onChange={(event) => setPaste(event.target.value)} placeholder="Paste email addresses here" className="min-h-24 w-full rounded border p-3" />
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs">DNS concurrency
              <select value={concurrency} onChange={(event) => setConcurrency(event.target.value)} className="ml-2 rounded border px-2 py-1">{[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}</option>)}</select>
            </label>
            <label className="text-xs">Delay per domain
              <select value={delayMs} onChange={(event) => setDelayMs(event.target.value)} className="ml-2 rounded border px-2 py-1">{[[0, 'No delay'], [250, '250 ms'], [500, '500 ms'], [1000, '1 second']].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            </label>
            <label className="text-xs">Maximum DNS retries
              <select value={maxRetryAttempts} onChange={(event) => setMaxRetryAttempts(Number(event.target.value))} className="ml-2 rounded border px-2 py-1">{[0, 1, 2, 3, 5, 10].map((value) => <option key={value} value={value}>{value}</option>)}</select>
            </label>
            <label className="text-xs">Retry interval
              <select value={retryDelayMs} onChange={(event) => setRetryDelayMs(Number(event.target.value))} className="ml-2 rounded border px-2 py-1">{[[100, '100 ms'], [250, '250 ms'], [500, '500 ms'], [1000, '1 second'], [2000, '2 seconds'], [5000, '5 seconds']].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            </label>
            <label className="text-xs">Request retries
              <select value={requestRetryAttempts} onChange={(event) => setRequestRetryAttempts(Number(event.target.value))} className="ml-2 rounded border px-2 py-1">{[0, 1, 2, 3, 5].map((value) => <option key={value} value={value}>{value}</option>)}</select>
            </label>
            <label className="text-xs">Request retry delay
              <select value={requestRetryDelayMs} onChange={(event) => setRequestRetryDelayMs(Number(event.target.value))} className="ml-2 rounded border px-2 py-1">{[[250, '250 ms'], [500, '500 ms'], [1000, '1 second'], [2000, '2 seconds'], [5000, '5 seconds']].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            </label>
            <button disabled={busy || !paste.trim()} onClick={() => startBulk(extractAddressCandidates(paste), 'Pasted email list', 'Pasted input')} className="rounded bg-green-700 px-3 py-2 text-sm text-white disabled:opacity-50">{busy ? 'Working…' : 'Verify Pasted List'}</button>
            <button disabled={busy} onClick={() => fileInputRef.current?.click()} className="rounded border px-3 py-2 text-sm disabled:opacity-50">Import CSV/TXT</button>
            <input ref={fileInputRef} type="file" accept=".csv,.txt,text/csv,text/plain" multiple hidden onChange={importFiles} />
          </div>
        </section>
      </section>

      <section className="rounded-xl border bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="font-bold">Verification progress and history</h3><p className="text-sm text-gray-600">{job?.filename || 'No verification selected'} · {taskStatusLabel}</p></div>
          <div className="flex flex-wrap gap-2">
            {job?.status === 'Pending' && job?.total > 0 && <button onClick={() => startJob(job)} disabled={busy} className="rounded border px-3 py-2 text-sm disabled:opacity-40">Start saved job</button>}
            {job?.status === 'Processing' && <button onClick={() => runAction('pause')} className="rounded border px-3 py-2 text-sm">Pause</button>}
            {['Paused', 'Failed'].includes(job?.status) && <button onClick={() => runAction('resume')} className="rounded border px-3 py-2 text-sm">Resume</button>}
            <button disabled={!active || busy} onClick={() => runAction('cancel')} className="rounded border border-red-300 px-3 py-2 text-sm text-red-700 disabled:opacity-40">Cancel</button>
            <button disabled={!job?._id || job?.status !== 'Completed' || Boolean(exportingFormat)} onClick={() => exportResults('csv')} className="rounded border px-3 py-2 text-sm disabled:opacity-40">{exportingFormat === 'csv' ? 'Exporting CSV…' : 'Export CSV'}</button>
            <button disabled={!job?._id || job?.status !== 'Completed' || Boolean(exportingFormat)} onClick={() => exportResults('txt')} className="rounded border px-3 py-2 text-sm disabled:opacity-40">{exportingFormat === 'txt' ? 'Exporting TXT…' : 'Export TXT'}</button>
            <button disabled={!job?._id || active} onClick={deleteJob} className="rounded border px-3 py-2 text-sm disabled:opacity-40">Delete</button>
          </div>
        </div>
        {jobs.length > 0 && <label className="mt-3 block text-sm">History
          <select value={job?._id || ''} onChange={(event) => { setJob(jobs.find((item) => item._id === event.target.value) || null); setPage(1); }} className="ml-2 max-w-full rounded border px-2 py-1">
            {jobs.map((item) => <option key={item._id} value={item._id}>{item.filename || 'Email list'} — {item.status}</option>)}
          </select>
        </label>}
        <div className="mt-4 flex flex-wrap justify-between gap-2 text-sm"><span>{job?.processed || 0} / {job?.total || 0} processed</span><span>{progress}%</span></div>
        <div className="mt-2 h-2 overflow-hidden rounded bg-gray-200"><div className="h-full bg-green-600 transition-all" style={{ width: `${progress}%` }} /></div>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-gray-600">
          <span>Imported: {importedCount}</span><span>Duplicates removed: {duplicatesRemoved}</span><span>Unique to process: {job?.total || 0}</span><span>Remaining: {remaining}</span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
          {[['Unique to process', job?.total], ['Processed', job?.processed], ['Valid', job?.valid], ['Invalid', job?.invalid], ['Catch-All', job?.catchAll], ['Risky', job?.risky], ['Unknown', job?.unknown]].map(([label, count]) => <div key={label} className="rounded bg-gray-50 p-2"><div className="text-xs text-gray-500">{label}</div><div className="font-semibold">{count || 0}</div></div>)}
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border bg-white shadow-sm">
        <div className="overflow-auto">
          <table className="min-w-[2000px] w-full text-left text-xs">
            <thead className="bg-gray-50"><tr>{['Email', 'Status', 'Verification level', 'Mailbox', 'Domain', 'DNS', 'A / AAAA / CNAME', 'MX', 'Mail server DNS', 'Provider', 'Disposable', 'Role-based', 'Catch-all', 'SMTP / Ports', 'Sending IP used', 'Reason', 'Confidence', 'Verified at'].map((heading) => <th key={heading} className="p-2">{heading}</th>)}</tr></thead>
            <tbody>{results.map((result) => (
              <tr key={result._id} className="border-t align-top">
                <td className="p-2">{result.originalEmail}</td>
                <td className="p-2"><span className={`rounded px-2 py-1 font-semibold ${result.status === 'Valid' ? 'bg-green-100 text-green-800' : result.status === 'Invalid' ? 'bg-red-100 text-red-800' : result.status === 'Risky' ? 'bg-amber-100 text-amber-900' : result.status === 'Catch-All' ? 'bg-purple-100 text-purple-800' : 'bg-gray-100 text-gray-800'}`}>{result.status}</span></td>
                <td className="p-2">{result.verificationLevel || 'Not Established'}</td>
                <td className="p-2">{result.mailboxExistence}</td><td className="p-2">{result.domainStatus}</td>
                <td className="p-2">{result.dnsStatus}</td>
                <td className="max-w-xs p-2">
                  A: {(result.dnsRecords?.a || []).map((record) => record.address || record).join(', ') || '—'}<br />
                  AAAA: {(result.dnsRecords?.aaaa || []).map((record) => record.address || record).join(', ') || '—'}<br />
                  CNAME: {(result.dnsRecords?.cname || []).join(', ') || '—'}
                </td>
                <td className="p-2">{result.mxStatus}</td>
                <td className="p-2">{result.mailServerAvailability} (DNS only)</td><td className="p-2">{result.provider || 'Unknown'}</td>
                <td className="p-2">{result.disposableStatus}</td><td className="p-2">{result.roleBased ? 'Yes' : 'No'}</td>
                <td className="p-2">{result.catchAllStatus}</td><td className="p-2">{result.smtpStatus} · Ports not tested</td>
                <td className="p-2">{result.authorizedSendingIpUsed ? result.actualOutboundSourceIp || 'Unknown' : 'Not used'}</td>
                <td className="max-w-sm p-2">{result.reason}</td><td className="p-2">{result.confidence}</td>
                <td className="p-2">{result.verifiedAt ? new Date(result.verifiedAt).toLocaleString() : '—'}</td>
              </tr>
            ))}</tbody>
          </table>
          {!results.length && <p className="p-8 text-center text-sm text-gray-500">No verification results yet.</p>}
        </div>
        {pagination.totalPages > 1 && <div className="flex items-center justify-center gap-4 border-t p-3 text-sm"><button disabled={page <= 1} onClick={() => setPage((value) => value - 1)} className="rounded border px-3 py-1 disabled:opacity-40">Previous</button><span>{page} / {pagination.totalPages}</span><button disabled={page >= pagination.totalPages} onClick={() => setPage((value) => value + 1)} className="rounded border px-3 py-1 disabled:opacity-40">Next</button></div>}
      </section>
    </div>
  );
}
