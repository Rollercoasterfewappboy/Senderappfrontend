import { useState, useEffect, useRef } from 'react';
import axios from '../../utils/apiClient';
import toast from 'react-hot-toast';
import EmailCompose from './EmailCompose';
import EmailSettings from './EmailSettings';
import { getPublicIP } from '../../utils/ipHelper';
import { io as ioClient } from 'socket.io-client';

// ============================================================
// DEFENSIVE HELPER: Safely convert FileList or any array-like
// object to a real JavaScript array
// ============================================================
function safeConvertToArray(obj) {
  if (!obj) return [];
  if (Array.isArray(obj)) return obj;
  
  // Try converting array-like objects (FileList, etc)
  try {
    // Check if it has length property and is iterable
    if (typeof obj === 'object' && 'length' in obj) {
      return Array.from(obj);
    }
  } catch (e) {
    console.warn('[EmailDashboard] Failed to convert to array:', e.message);
  }
  
  return [];
}

const SENT_EMAIL_STATUSES = new Set(['Accepted', 'Sent', 'Success']);
const FAILED_EMAIL_STATUSES = new Set(['Failed']);
const MAX_RECENT_EMAIL_ACTIVITIES = 100;

function upsertEmailActivities(previous, incoming) {
  const statusRank = { Queued: 0, Processing: 1, Accepted: 2, Sent: 2, Failed: 2, Unknown: 2, Cancelled: 2 };
  const activities = new Map(
    previous
      .filter((item) => item?.email)
      .map((item) => [item.email.toLowerCase(), item]),
  );

  for (const activity of incoming) {
    if (!activity?.email) continue;
    const key = activity.email.toLowerCase();
    const current = activities.get(key);
    if (current && (statusRank[current.status] || 0) > (statusRank[activity.status] || 0)) continue;
    activities.delete(key);
    activities.set(key, current ? { ...current, ...activity } : activity);
  }

  return [...activities.values()].slice(-MAX_RECENT_EMAIL_ACTIVITIES).reverse();
}

function toEmailActivity(recipient) {
  const status = recipient.status === 'Accepted' || recipient.status === 'Success'
    ? 'Accepted'
    : recipient.status || 'Queued';
  return {
    email: recipient.email || recipient.recipient,
    subject: recipient.subject || '',
    smtpUsed: recipient.smtpUsed || null,
    status,
    success: SENT_EMAIL_STATUSES.has(status) ? true : FAILED_EMAIL_STATUSES.has(status) ? false : undefined,
    error: recipient.error || null,
    sentAt: recipient.sentAt || recipient.processedAt || null,
  };
}

function getOperationState(job) {
  if (job.operationState && job.operationState !== 'Ready') return job.operationState;
  if (job.status === 'Paused') return 'Paused';
  if (job.status === 'Cancellation Requested') return 'Stopping';
  if (job.status === 'Partially Cancelled') return 'Cancelled';
  if (['Completed', 'Failed', 'Cancelled'].includes(job.status)) return job.status;
  if (['Pending', 'Queued', 'Processing'].includes(job.status)) return 'Sending';
  return 'Ready';
}

export default function EmailDashboard() {
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState(null);
  const [logs, setLogs] = useState([]);
  const [smtpLogs, setSmtpLogs] = useState([]);
  const [activeLogTab, setActiveLogTab] = useState('email'); // 'email' or 'smtp'
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [loadingSmtpLogs, setLoadingSmtpLogs] = useState(true);
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [emailPage, setEmailPage] = useState(1);
  const [emailLimit, setEmailLimit] = useState(25);
  const [emailPagination, setEmailPagination] = useState({ total: 0, page: 1, limit: 25, totalPages: 0 });
  const [smtpPage, setSmtpPage] = useState(1);
  const [smtpLimit, setSmtpLimit] = useState(25);
  const [smtpPagination, setSmtpPagination] = useState({ total: 0, page: 1, limit: 25, totalPages: 0 });
  const emailPageRef = useRef(emailPage);
  const emailLimitRef = useRef(emailLimit);
  const smtpPageRef = useRef(smtpPage);
  const smtpLimitRef = useRef(smtpLimit);
  // Live send progress
  const [queuedTotal, setQueuedTotal] = useState(0);
  const [sentCount, setSentCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [remainingCount, setRemainingCount] = useState(0);
  const [liveActivities, setLiveActivities] = useState([]);
  const [jobMetrics, setJobMetrics] = useState(null);
  const [currentJobId, setCurrentJobId] = useState(null);
  const [recipientPage, setRecipientPage] = useState(1);
  const [recipientPageRows, setRecipientPageRows] = useState([]);
  const [recipientPageCount, setRecipientPageCount] = useState(0);
  const [recipientPageTotalPages, setRecipientPageTotalPages] = useState(1);
  const [sendingJobs, setSendingJobs] = useState([]);
  const [failedRecipientsJobId, setFailedRecipientsJobId] = useState('');
  const [failedRecipientsJobStatus, setFailedRecipientsJobStatus] = useState('');
  const [failedRecipients, setFailedRecipients] = useState([]);
  const [failedRecipientsCount, setFailedRecipientsCount] = useState(0);
  const [failedRecipientsPage, setFailedRecipientsPage] = useState(1);
  const [failedRecipientsTotalPages, setFailedRecipientsTotalPages] = useState(1);
  const [failedRecipientsRefresh, setFailedRecipientsRefresh] = useState(0);
  const [loadingFailedRecipients, setLoadingFailedRecipients] = useState(false);
  const [failedRecipientsError, setFailedRecipientsError] = useState('');
  const [failedRecipientsNotice, setFailedRecipientsNotice] = useState('');
  const [downloadingFailedRecipients, setDownloadingFailedRecipients] = useState(false);
  const [clearingFailedRecipients, setClearingFailedRecipients] = useState(false);
  const failedRecipientsJobIdRef = useRef('');
  const failedRecipientsRequestRevisionRef = useRef(0);
  const failedRecipientsRefreshTimerRef = useRef(null);
  const lastFailedRecipientsRefreshAtRef = useRef(0);
  const currentJobIdRef = useRef(null);
  const latestEmailJobIdRef = useRef('');
  const latestEmailJobStartedAtRef = useRef(0);
  const sendInFlightRef = useRef(false);
  const sendIdempotencyRef = useRef(null);

  useEffect(() => {
    failedRecipientsJobIdRef.current = failedRecipientsJobId;
  }, [failedRecipientsJobId]);

  const selectFailedRecipientsJob = (jobId, status = '') => {
    const nextJobId = String(jobId || '');
    if (failedRecipientsJobIdRef.current === nextJobId) {
      if (status) setFailedRecipientsJobStatus(status);
      return;
    }
    if (failedRecipientsRefreshTimerRef.current) {
      clearTimeout(failedRecipientsRefreshTimerRef.current);
      failedRecipientsRefreshTimerRef.current = null;
    }
    lastFailedRecipientsRefreshAtRef.current = 0;
    failedRecipientsJobIdRef.current = nextJobId;
    failedRecipientsRequestRevisionRef.current += 1;
    setFailedRecipientsJobId(nextJobId);
    setFailedRecipientsJobStatus(status);
    setFailedRecipients([]);
    setFailedRecipientsCount(0);
    setFailedRecipientsPage(1);
    setFailedRecipientsTotalPages(1);
    setFailedRecipientsError('');
    setFailedRecipientsNotice('');
    setLoadingFailedRecipients(Boolean(nextJobId));
  };

  const scheduleFailedRecipientsRefresh = () => {
    if (failedRecipientsRefreshTimerRef.current) return;
    const elapsed = Date.now() - lastFailedRecipientsRefreshAtRef.current;
    const delay = Math.max(0, 1000 - elapsed);
    failedRecipientsRefreshTimerRef.current = setTimeout(() => {
      failedRecipientsRefreshTimerRef.current = null;
      lastFailedRecipientsRefreshAtRef.current = Date.now();
      setFailedRecipientsRefresh((current) => current + 1);
    }, delay);
  };

  useEffect(() => () => {
    if (failedRecipientsRefreshTimerRef.current) clearTimeout(failedRecipientsRefreshTimerRef.current);
  }, []);

  useEffect(() => {
    fetchSettings();
    fetchLogs(emailPage, emailLimit);
    fetchSmtpLogs(smtpPage, smtpLimit);
    // Setup Socket.IO listener for real-time email progress
    let socket;
    let disposed = false;
    (async () => {
      try {
        const profileRes = await axios.get('/api/auth/profile');
        if (disposed) return;
        const userId = profileRes.data?.user?.id || profileRes.data?.user?._id;
        if (!userId) return;
        let backendOrigin = '';
        if (axios.defaults.baseURL) {
          backendOrigin = axios.defaults.baseURL.replace(/\/api$/, '');
        }
        if (!backendOrigin || backendOrigin === 'null') {
          backendOrigin = window.location.origin || undefined;
        }

        socket = ioClient(backendOrigin || undefined, {
          auth: { token: localStorage.getItem('token') || localStorage.getItem('globalAdminToken') },
          path: '/socket.io/',
          transports: ['polling', 'websocket'],
          timeout: 30000,
          autoConnect: false,
        });

        socket.on('connect', () => {
          try { socket.emit('join-room', userId); } catch (e) {}
        });
        socket.on('connect_error', (err) => {
          console.warn('[EmailDashboard] Socket connect_error:', err?.message || err);
        });
        socket.on('connect_failed', (err) => {
          console.warn('[EmailDashboard] Socket connect_failed:', err?.message || err);
        });
        socket.on('error', (err) => {
          console.warn('[EmailDashboard] Socket error:', err?.message || err);
        });

        socket.on('email-send-start', (data) => {
          const eventJobId = String(data?.jobId || '');
          if (!eventJobId) return;
          const eventStartedAt = Date.parse(data.startedAt || data.createdAt || '') || 0;
          const latestJobId = latestEmailJobIdRef.current;
          if (latestJobId && latestJobId !== eventJobId) {
            if (sendInFlightRef.current) return;
            if (!eventStartedAt || (latestEmailJobStartedAtRef.current && eventStartedAt < latestEmailJobStartedAtRef.current)) return;
          }
          latestEmailJobIdRef.current = eventJobId;
          latestEmailJobStartedAtRef.current = eventStartedAt || Date.now();
          currentJobIdRef.current = eventJobId;
          setCurrentJobId(eventJobId);
          selectFailedRecipientsJob(eventJobId, data.status || 'Processing');
          setRecipientPage(1);
          setSendingJobs((previous) => [
            { _id: eventJobId, channel: 'email', status: 'Processing', createdAt: new Date().toISOString() },
            ...previous.filter((job) => String(job._id) !== eventJobId),
          ].slice(0, 100));
          sendInFlightRef.current = true;
          setJobMetrics((previous) => ({ ...previous, ...data }));
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(typeof data.remaining === 'number' ? data.remaining : (data.total || 0));
          if (Array.isArray(data.recipients)) {
            setLiveActivities(data.recipients.map(toEmailActivity));
          } else setLiveActivities([]);
        });

        socket.on('email-send-progress', (data) => {
          const eventJobId = String(data?.jobId || '');
          if (!eventJobId || (latestEmailJobIdRef.current && eventJobId !== latestEmailJobIdRef.current)) return;
          setJobMetrics((previous) => ({ ...previous, ...data }));
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(typeof data.remaining === 'number' ? data.remaining : Math.max(0, (data.total || 0) - ((data.successful || 0) + (data.failed || 0))));
          if (data.last) {
            setLiveActivities((prev) => upsertEmailActivities(prev, [toEmailActivity(data.last)]));
            const address = data.last.email || data.last.recipient;
            if (address && eventJobId === String(failedRecipientsJobIdRef.current)) {
              if (data.last.status && data.last.status !== 'Failed') {
                const normalizedAddress = String(address).toLowerCase();
                setFailedRecipients((previous) => previous.filter(item => item.toLowerCase() !== normalizedAddress));
              }
              scheduleFailedRecipientsRefresh();
            }
          }
        });

        socket.on('email-failed-recipients-cleared', (data) => {
          if (String(data.jobId) === String(failedRecipientsJobIdRef.current)) {
            failedRecipientsRequestRevisionRef.current += 1;
            setFailedRecipients([]);
            setFailedRecipientsCount(0);
            setFailedRecipientsPage(1);
            setFailedRecipientsTotalPages(1);
            setFailedRecipientsNotice('');
            setFailedRecipientsRefresh((current) => current + 1);
          }
        });

        socket.on('email-send-complete', (data) => {
          const eventJobId = String(data?.jobId || '');
          if (!eventJobId || (latestEmailJobIdRef.current && eventJobId !== latestEmailJobIdRef.current)) return;
          setJobMetrics((previous) => ({ ...previous, ...data }));
          setSendingJobs((previous) => previous.map((job) => (
            String(job._id) === eventJobId
              ? { ...job, status: data.operationState || 'Completed' }
              : job
          )));
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(typeof data.remaining === 'number' ? data.remaining : Math.max(0, (data.total || 0) - ((data.successful || 0) + (data.failed || 0))));
          fetchLogs(emailPageRef.current, emailLimitRef.current);
          if (eventJobId === String(failedRecipientsJobIdRef.current)) setFailedRecipientsJobStatus(data.status || 'Completed');
          if (eventJobId === String(failedRecipientsJobIdRef.current)) {
            setFailedRecipientsPage(1);
            setFailedRecipientsRefresh((current) => current + 1);
          }
          sendInFlightRef.current = false;
          if (String(latestEmailJobIdRef.current) === eventJobId) currentJobIdRef.current = null;
          setCurrentJobId(null);
        });

        socket.on('email-send-cancelled', (data) => {
          const eventJobId = String(data?.jobId || '');
          if (!eventJobId || (latestEmailJobIdRef.current && eventJobId !== latestEmailJobIdRef.current)) return;
          setJobMetrics((previous) => ({ ...previous, ...data }));
          setSendingJobs((previous) => previous.map((job) => (
            String(job._id) === eventJobId
              ? { ...job, status: data.operationState || 'Cancelled' }
              : job
          )));
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(Math.max(0, (data.total || 0) - ((data.successful || 0) + (data.failed || 0))));
          fetchLogs(emailPageRef.current, emailLimitRef.current);
          if (eventJobId === String(failedRecipientsJobIdRef.current)) setFailedRecipientsJobStatus(data.status || 'Cancelled');
          if (eventJobId === String(failedRecipientsJobIdRef.current)) {
            setFailedRecipientsPage(1);
            setFailedRecipientsRefresh((current) => current + 1);
          }
          sendInFlightRef.current = false;
          if (String(latestEmailJobIdRef.current) === eventJobId) currentJobIdRef.current = null;
          setCurrentJobId(null);
        });
        if (!disposed) socket.connect();
      } catch (e) {
        if (!disposed) console.warn('[EmailDashboard] Socket setup failed:', e.message || e);
      }
    })();
    return () => {
      disposed = true;
      if (socket) {
        socket.removeAllListeners();
        socket.disconnect();
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    axios.get('/composition/sending-jobs').then((response) => {
      if (cancelled) return;
      const emailJobs = (response.data?.jobs || []).filter((job) => job.channel === 'email');
      setSendingJobs(emailJobs);
      const activeJob = emailJobs.find((job) =>
        ['Pending', 'Queued', 'Processing', 'Paused', 'Cancellation Requested'].includes(job.status)
      );
      if (!sendInFlightRef.current) {
        const selectedJob = emailJobs.find((job) => String(job._id) === String(failedRecipientsJobIdRef.current))
          || activeJob
          || emailJobs[0];
        selectFailedRecipientsJob(selectedJob?._id || '', selectedJob?.status || '');
        if (activeJob) {
          latestEmailJobIdRef.current = String(activeJob._id);
          latestEmailJobStartedAtRef.current = Date.parse(activeJob.startedAt || activeJob.createdAt || '') || Date.now();
          currentJobIdRef.current = String(activeJob._id);
        } else if (!latestEmailJobIdRef.current && emailJobs[0]) {
          latestEmailJobIdRef.current = String(emailJobs[0]._id);
          latestEmailJobStartedAtRef.current = Date.parse(emailJobs[0].startedAt || emailJobs[0].createdAt || '') || 0;
        }
      }
      if (activeJob) {
        sendInFlightRef.current = true;
        setCurrentJobId(activeJob._id);
        setJobMetrics((previous) => ({
          ...previous,
          status: activeJob.status,
          operationState: getOperationState(activeJob),
        }));
      }
    }).catch((error) => {
      console.warn('[EmailDashboard] Failed to restore active email progress:', error?.message || error);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!failedRecipientsJobId) {
      setFailedRecipients([]);
      setFailedRecipientsCount(0);
      setFailedRecipientsPage(1);
      setFailedRecipientsTotalPages(1);
      setFailedRecipientsError('');
      setFailedRecipientsNotice('');
      setLoadingFailedRecipients(false);
      return undefined;
    }
    const terminalStatuses = new Set(['Completed', 'Failed', 'Cancelled', 'Partially Cancelled']);
    if (!terminalStatuses.has(failedRecipientsJobStatus)) {
      failedRecipientsRequestRevisionRef.current += 1;
      setFailedRecipients([]);
      setFailedRecipientsCount(0);
      setFailedRecipientsPage(1);
      setFailedRecipientsTotalPages(1);
      setFailedRecipientsError('');
      setLoadingFailedRecipients(false);
      setFailedRecipientsNotice('Failed recipients are available when this sending process finishes.');
      return undefined;
    }

    let stopped = false;
    let polling = false;
    const requestRevision = failedRecipientsRequestRevisionRef.current;
    const isCurrentSelection = () => (
      !stopped
      && requestRevision === failedRecipientsRequestRevisionRef.current
      && String(failedRecipientsJobIdRef.current) === String(failedRecipientsJobId)
    );
    const loadFailedRecipients = async (showLoading = false) => {
      if (!isCurrentSelection() || polling) return;
      polling = true;
      if (showLoading) setLoadingFailedRecipients(true);
      try {
        const response = await axios.get(
          `/composition/sending-jobs/${failedRecipientsJobId}/failed-recipients?page=${failedRecipientsPage}&limit=100`,
        );
        if (isCurrentSelection()) {
          const count = Number(response.data?.count) || 0;
          const totalPages = Math.max(1, Number(response.data?.totalPages) || 1);
          setFailedRecipients(response.data?.recipients || []);
          setFailedRecipientsCount(count);
          setFailedRecipientsTotalPages(totalPages);
          setFailedRecipientsPage((page) => Math.min(page, totalPages));
          setFailedRecipientsError('');
          setFailedRecipientsNotice(count === 0 ? 'No failed recipients found for this campaign.' : '');
        }
      } catch (error) {
        if (isCurrentSelection()) {
          console.warn('[EmailDashboard] Failed to load failed recipients:', error?.message || error);
          setFailedRecipientsError('Unable to load failed recipients for this sending job.');
        }
      } finally {
        polling = false;
        if (showLoading && isCurrentSelection()) setLoadingFailedRecipients(false);
      }
    };

    loadFailedRecipients(true);
    const timer = currentJobId === failedRecipientsJobId
      ? setInterval(() => loadFailedRecipients(), 3000)
      : null;
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
    };
  }, [failedRecipientsJobId, failedRecipientsJobStatus, failedRecipientsPage, failedRecipientsRefresh, currentJobId]);

  useEffect(() => {
    if (!currentJobId) return undefined;
    let stopped = false;
    let polling = false;
    const pollJob = async () => {
      if (stopped || polling) return;
      polling = true;
      try {
        const response = await axios.get(`/composition/sending-jobs/${currentJobId}`);
        const job = response.data?.job;
        if (!job || stopped) return;

        const normalized = job.recipientStorageVersion === 2;
        if (normalized) {
          const recipientsResponse = await axios.get(
            `/composition/sending-jobs/${currentJobId}/recipients?page=${recipientPage}&limit=100`,
          );
          if (stopped) return;
          setRecipientPageRows(recipientsResponse.data?.recipients || []);
          setRecipientPageCount(recipientsResponse.data?.count || 0);
          setRecipientPageTotalPages(recipientsResponse.data?.totalPages || 1);
        } else {
          setRecipientPageRows([]);
          setRecipientPageCount(0);
          setRecipientPageTotalPages(1);
        }
        let uniqueRecipients = [];
        if (normalized) {
          setQueuedTotal(job.totalRecipients || 0);
          setSentCount(job.successCount || 0);
          setFailedCount(job.failedCount || 0);
          setRemainingCount((job.pendingCount || 0) + (job.processingCount || 0) + (job.retryingCount || 0) + (job.deferredCount || 0));
        } else {
          const recipients = (job.recipients || []).map((recipient) => toEmailActivity(recipient));
          uniqueRecipients = [...new Map(
            recipients.filter((recipient) => recipient.email).map((recipient) => [recipient.email.toLowerCase(), recipient])
          ).values()];
          const successful = uniqueRecipients.filter((recipient) => SENT_EMAIL_STATUSES.has(recipient.status)).length;
          const failed = uniqueRecipients.filter((recipient) => FAILED_EMAIL_STATUSES.has(recipient.status)).length;
          const total = uniqueRecipients.length;
          setQueuedTotal(total);
          setSentCount(successful);
          setFailedCount(failed);
          const pending = uniqueRecipients.filter((recipient) => ['Pending', 'Queued'].includes(recipient.status)).length;
          const processing = uniqueRecipients.filter((recipient) => recipient.status === 'Processing').length;
          const retrying = uniqueRecipients.filter((recipient) => recipient.status === 'Retrying').length;
          const deferred = uniqueRecipients.filter((recipient) => recipient.status === 'Deferred').length;
          setRemainingCount(pending + processing + retrying + deferred);
        }
        if (!normalized) setLiveActivities((previous) => upsertEmailActivities(previous, uniqueRecipients));
        setJobMetrics({
          recipientStorageVersion: job.recipientStorageVersion || 1,
          status: job.status,
          operationState: getOperationState(job),
          pending: normalized ? (job.pendingCount || 0) : uniqueRecipients.filter((recipient) => ['Pending', 'Queued'].includes(recipient.status)).length,
          processing: normalized ? (job.processingCount || 0) : uniqueRecipients.filter((recipient) => recipient.status === 'Processing').length,
          retrying: normalized ? (job.retryingCount || 0) : uniqueRecipients.filter((recipient) => recipient.status === 'Retrying').length,
          deferred: normalized ? (job.deferredCount || 0) : uniqueRecipients.filter((recipient) => recipient.status === 'Deferred').length,
          uncertain: normalized ? (job.unknownCount || 0) : uniqueRecipients.filter((recipient) => ['Unknown', 'Uncertain'].includes(recipient.status)).length,
          cancelled: normalized ? (job.cancelledCount || 0) : uniqueRecipients.filter((recipient) => recipient.status === 'Cancelled').length,
          configuredThreads: job.configuredThreads || 1,
          activeThreads: (job.workers || []).filter((worker) => ['Active', 'Processing'].includes(worker.status)).length,
          currentConnections: job.currentConnections || 0,
          maxConcurrentConnections: job.maxConcurrentConnections || 1,
          workers: job.workers || [],
          averageProcessingMs: job.averageProcessingMs || 0,
          totalProcessingMs: job.totalProcessingMs || 0,
          smtpSendMsTotal: job.smtpSendMsTotal || 0,
          queueWaitMs: job.queueWaitMs || 0,
          totalProcessed: job.processedCount || 0,
          startedAt: job.startedAt || job.createdAt,
          lastSubmissionAt: job.lastSubmissionAt || null,
          recipientTimestamps: uniqueRecipients.map((recipient) => recipient.processedAt).filter(Boolean),
        });

        if (['Completed', 'Failed', 'Cancelled', 'Partially Cancelled'].includes(job.status)) {
          fetchLogs(emailPageRef.current, emailLimitRef.current);
          sendInFlightRef.current = false;
          setCurrentJobId(null);
        }
      } catch (error) {
        console.warn('[EmailDashboard] Failed to refresh sending job progress:', error?.message || error);
      } finally {
        polling = false;
      }
    };

    pollJob();
    const timer = setInterval(pollJob, 3000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [currentJobId, recipientPage]);

  const controlSendingJob = async (action, jobId) => {
    const previousMetrics = jobMetrics;
    if (action === 'cancel') {
      setJobMetrics((previous) => ({
        ...previous,
        status: 'Cancellation Requested',
        operationState: 'Stopping',
      }));
    }
    let response;
    try {
      response = await axios.post(`/composition/sending-jobs/${jobId}/${action}`);
    } catch (error) {
      if (action === 'cancel') {
        setJobMetrics((current) => current?.operationState === 'Stopping' ? previousMetrics : current);
      }
      throw error;
    }
    const job = response.data?.job;
    if (job) {
      setJobMetrics((previous) => ({
        ...previous,
        status: job.status,
        operationState: job.operationState || job.status,
      }));
    }
    return job;
  };

  useEffect(() => {
    emailPageRef.current = emailPage;
  }, [emailPage]);

  useEffect(() => {
    emailLimitRef.current = emailLimit;
  }, [emailLimit]);

  useEffect(() => {
    smtpPageRef.current = smtpPage;
  }, [smtpPage]);

  useEffect(() => {
    smtpLimitRef.current = smtpLimit;
  }, [smtpLimit]);

  useEffect(() => {
    if (activeLogTab === 'smtp') {
      fetchSmtpLogs();
    }
  }, [activeLogTab]);

  useEffect(() => {
    fetchLogs(emailPage, emailLimit);
  }, [emailPage, emailLimit]);

  useEffect(() => {
    if (activeLogTab === 'smtp') {
      fetchSmtpLogs(smtpPage, smtpLimit);
    }
  }, [smtpPage, smtpLimit, activeLogTab]);

  const fetchSettings = async () => {
    setLoadingSettings(true);
    try {
      const res = await axios.get('/email/settings');
      setSettings(res.data.settings);
    } catch {}
    setLoadingSettings(false);
  };

  const fetchLogs = async (page = 1, limit = emailLimit) => {
    setLoadingLogs(true);
    try {
      const res = await axios.get('/email/logs', {
        params: { page, limit },
      });
      setLogs(res.data.logs || []);
      setEmailPagination(res.data.pagination || { total: 0, page, limit, totalPages: 0 });
    } catch (err) {
      console.warn('[EmailDashboard] fetchLogs failed:', err?.message || err);
      setLogs([]);
    }
    setLoadingLogs(false);
  };

  const fetchSmtpLogs = async (page = 1, limit = smtpLimit) => {
    setLoadingSmtpLogs(true);
    try {
      const res = await axios.get('/email/smtp-logs', {
        params: { page, limit },
      });
      setSmtpLogs(res.data.logs || []);
      setSmtpPagination(res.data.pagination || { total: 0, page, limit, totalPages: 0 });
    } catch (err) {
      console.warn('[EmailDashboard] fetchSmtpLogs failed:', err?.message || err);
      setSmtpLogs([]);
    }
    setLoadingSmtpLogs(false);
  };

  const handleSend = async (emailData) => {
    if (sendInFlightRef.current) {
      toast.error('A send is already in progress. Please wait for it to finish or stop it first.');
      return { success: false, cancelled: false, error: 'A send is already in progress.' };
    }

    sendInFlightRef.current = true;
    let backgroundJobQueued = false;

    try {
      // Validate attachments before processing
      if (emailData.attachments && typeof emailData.attachments !== 'object') {
        throw new Error('Invalid attachments format');
      }
      
      const attachmentsArray = safeConvertToArray(emailData.attachments);
      const submissionFingerprint = JSON.stringify({
        to: emailData.to,
        bcc: emailData.bcc,
        replyTo: emailData.replyTo,
        subject: emailData.subject,
        body: emailData.body,
        bodyPlainText: emailData.bodyPlainText,
        ctaText: emailData.ctaText,
        ctaLink: emailData.ctaLink,
        attachments: attachmentsArray.map((file) => [file.name, file.size, file.lastModified]),
      });
      if (sendIdempotencyRef.current?.fingerprint !== submissionFingerprint) {
        sendIdempotencyRef.current = {
          fingerprint: submissionFingerprint,
          key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
      }

      const formData = new FormData();
      formData.append('idempotencyKey', sendIdempotencyRef.current.key);
      // Convert arrays to comma-separated strings for FormData
      formData.append('to', Array.isArray(emailData.to) ? emailData.to.join(',') : emailData.to);
      formData.append('bcc', Array.isArray(emailData.bcc) ? emailData.bcc.join(',') : emailData.bcc);
      formData.append('replyTo', emailData.replyTo || '');
      formData.append('subject', emailData.subject);
      formData.append('body', emailData.body || '');
      formData.append('bodyPlainText', emailData.bodyPlainText || '');
      formData.append('ctaText', emailData.ctaText || '');
      formData.append('ctaLink', emailData.ctaLink || '');
      formData.append('htmlAlignment', emailData.htmlAlignment || 'center');
      formData.append('htmlMarginTop', emailData.htmlMarginTop || 24);
      formData.append('htmlMarginBottom', emailData.htmlMarginBottom || 16);
      formData.append('fromName', emailData.fromName || '');
      formData.append('fromEmail', emailData.fromEmail || '');
      formData.append('fromNameSelectionMode', emailData.fromNameSelectionMode || 'Manual');
      formData.append('fromEmailSelectionMode', 'Manual');
      if (emailData.analysis) {
        const analysisPayload = typeof emailData.analysis === 'string'
          ? emailData.analysis
          : JSON.stringify(emailData.analysis);
        formData.append('analysis', analysisPayload);
      }
      
      // Append bodyImage if present
      if (emailData.bodyImage) {
        formData.append('bodyImage', JSON.stringify(emailData.bodyImage));
      }
      
      // Safely handle attachments with comprehensive error handling
      try {
        if (attachmentsArray.length > 0) {
          attachmentsArray.forEach((file, idx) => {
            if (!file || !file.name) {
              console.warn(`[EmailDashboard] Skipping invalid attachment at index ${idx}`);
              return;
            }
            formData.append('attachments', file);
          });
        }
      } catch (attachmentError) {
        throw new Error(`Failed to process attachments: ${attachmentError.message}`);
      }

      // Fetch real public IP for IP validation
      let clientPublicIP;
      try {
        clientPublicIP = await getPublicIP({ forceRefresh: true });
      } catch (ipError) {
        console.error('[Email Send] Failed to fetch public IP:', ipError);
        toast.error('Unable to verify your IP address. Please check your internet connection and try again.');
        return;
      }

      // ✅ CRITICAL: When sending FormData, DO NOT set Content-Type header
      // Let axios/browser automatically set it with the correct multipart/form-data boundary
      // BUT DO send the detected public IP in a custom header for server-side IP validation
      const response = await axios.post('/email/send', formData, {
        headers: {
          'x-user-public-ip': clientPublicIP  // Backend expects this header for IP validation
        },
        timeout: 30000,
      });
      if (response.data.jobId) {
        backgroundJobQueued = true;
        sendIdempotencyRef.current = null;
        const jobId = String(response.data.jobId);
        latestEmailJobIdRef.current = jobId;
        latestEmailJobStartedAtRef.current = Date.now();
        currentJobIdRef.current = jobId;
        setCurrentJobId(jobId);
        selectFailedRecipientsJob(jobId, response.data.status || 'Queued');
        setSendingJobs((previous) => [
          {
            _id: jobId,
            channel: 'email',
            status: response.data.status || 'Queued',
            createdAt: new Date().toISOString(),
          },
          ...previous.filter((job) => String(job._id) !== jobId),
        ].slice(0, 100));
        const operationState = response.data.operationState === 'Ready'
          ? (['Completed', 'Failed', 'Cancelled', 'Partially Cancelled'].includes(response.data.status) ? response.data.status : 'Sending')
          : response.data.operationState || 'Sending';
        const total = response.data.total || 0;
        setJobMetrics({
          status: response.data.status || 'Queued',
          operationState,
          pending: total,
          processing: 0,
          retrying: 0,
          deferred: 0,
          uncertain: 0,
          cancelled: 0,
        });
        setLiveActivities([]);
        setQueuedTotal(response.data.total || 0);
        setSentCount(0);
        setFailedCount(0);
        setRemainingCount(response.data.total || 0);
      }
      if (!response.data.jobId) sendIdempotencyRef.current = null;
      
      if (response.data.summary) {
        const { total, successful, failed } = response.data.summary;
        setQueuedTotal(total || 0);
        setSentCount(successful || 0);
        setFailedCount(failed || 0);
        setRemainingCount(Math.max(0, (total || 0) - ((successful || 0) + (failed || 0))));
        toast.success(`Delivery report: ${successful}/${total} sent, ${failed} failed`);
      }
      
      // Ensure response includes `success` property
      if (typeof response.data.success === 'undefined') {
        console.warn('[EmailDashboard] Response missing success field:', response.data);
        // treat as failure but allow caller to inspect data
      }
      
      if (!response.data.success) {
        // we no longer throw default error; return data so caller can decide
        return response.data;
      }
      fetchLogs(emailPage, emailLimit);
      return response.data;
    } catch (error) {
      if (error?.code !== 'ECONNABORTED' && !/timeout|network error/i.test(error?.message || '')) {
        sendIdempotencyRef.current = null;
      }
      const respData = error?.response?.data;
      const status = error?.response?.status;
      let readable = error?.message || 'Unknown error';

      if (respData) {
        if (typeof respData === 'string') {
          readable = respData;
        } else if (typeof respData === 'object' && respData !== null) {
          if (typeof respData.error === 'string' && respData.error.trim().length > 0) {
            readable = respData.error;
          } else if (typeof respData.message === 'string' && respData.message.trim().length > 0) {
            readable = respData.message;
          } else {
            readable = 'The server returned an error while sending your message. Please check the logs and try again.';
          }
        }
      }

      if (error?.code === 'ECONNABORTED' || /timeout/i.test(readable)) {
        readable = 'The email send request took longer than expected and timed out. Your message may still have been delivered. Please check the send logs or try again if it did not arrive.';
      }

      console.error('[Email Send] Full Error Details - status:', status, 'data:', respData, 'message:', error?.message);

      if (respData && typeof respData === 'object' && (respData.error || respData.message || respData.detectedIp || respData.authorizedIps || respData.allowedIps || respData.reason)) {
        // Preserve structured backend response so UI can render IP authorization details
        return respData;
      }
      // Throw a readable Error so EmailCompose can display it for non-API failures
      throw new Error(readable);
    } finally {
      if (!backgroundJobQueued) sendInFlightRef.current = false;
    }
  };

  const handleSaveSettings = async (form) => {
    // Map frontend form to backend expected structure
    const provider = form.provider;
    const smtp = provider === 'smtp' ? form.smtp : null;
    const aws = provider === 'aws' ? form.aws : null;
    const resend = provider === 'resend' ? form.resend : null;
    const subjectMode = form.subjectMode || 'Manual';

    console.log('[EmailDashboard] handleSaveSettings called, provider=', provider, { smtp, aws, resend, subjectMode });

    try {
      console.log('[EmailDashboard] Saving settings to backend...');
      const res = await axios.post('/email/settings', {
        provider,
        smtp,
        aws,
        resend,
        fromEmail: form.fromEmail,
        subjectMode,
        fromNameSelectionMode: form.fromNameSelectionMode || 'Manual',
        fromEmailSelectionMode: 'Manual',
      }, { timeout: 20000 });
      console.log('[EmailDashboard] Save settings response:', res.data);
      // Optimistically update local settings so UI reflects new values immediately
      setSettings(res.data.settings);
      toast.success('Settings saved successfully');
    } catch (saveErr) {
      const msg = saveErr?.response?.data?.message || saveErr.message || 'Unknown save error';
      console.error('[EmailDashboard] Save settings failed:', msg, saveErr);
      toast.error(`Save failed: ${msg}`);
      // propagate so the form component shows error
      throw new Error(`Save failed: ${msg}`);
    }

    // make sure latest settings are fetched before closing modal
    await fetchSettings();
    setShowSettings(false);
  };

  const handleClearLogs = async () => {
    if (!window.confirm('Are you sure you want to clear all email logs?')) return;
    await axios.delete('/email/logs');
    fetchLogs(emailPage, emailLimit);
  };

  const handleClearSmtpLogs = async () => {
    if (!window.confirm('Are you sure you want to clear all SMTP failover logs?')) return;
    await axios.delete('/email/smtp-logs');
    fetchSmtpLogs(smtpPage, smtpLimit);
  };

  const downloadFailedRecipients = async () => {
    const jobId = String(failedRecipientsJobIdRef.current || '');
    if (!jobId || downloadingFailedRecipients || loadingFailedRecipients) return;
    setDownloadingFailedRecipients(true);
    let exportedCount = failedRecipientsCount;
    try {
      const response = await axios.get(
        `/composition/sending-jobs/${jobId}/failed-recipients.txt`,
        { responseType: 'blob' },
      );
      const countHeader = response.headers?.['x-failed-recipient-count'];
      if (countHeader !== undefined) {
        const exportCount = Number(countHeader);
        if (!Number.isSafeInteger(exportCount) || exportCount < 0) {
          throw new Error('The server returned an invalid failed-recipient count.');
        }
        exportedCount = exportCount;
        if (exportCount === 0) {
          setFailedRecipientsCount(0);
          setFailedRecipients([]);
          setFailedRecipientsNotice('No failed recipients found for this campaign.');
          setFailedRecipientsRefresh((current) => current + 1);
          return;
        }
        if (exportCount !== failedRecipientsCount) {
          setFailedRecipientsCount(exportCount);
          setFailedRecipientsPage(1);
          setFailedRecipientsRefresh((current) => current + 1);
        }
      }
      const url = window.URL.createObjectURL(new Blob([response.data], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `failed-recipients-${jobId}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
      setFailedRecipientsNotice(`Downloaded ${exportedCount} failed recipient${exportedCount === 1 ? '' : 's'}.`);
    } catch (error) {
      let message = error?.response?.data?.error || error?.message || 'Unable to download failed recipients.';
      if (error?.response?.data instanceof Blob) {
        try {
          const responseText = await error.response.data.text();
          message = JSON.parse(responseText).error || message;
        } catch {
          message = 'Unable to download failed recipients.';
        }
      }
      console.error('[EmailDashboard] Failed to download failed recipients:', message);
      toast.error(message);
    } finally {
      setDownloadingFailedRecipients(false);
    }
  };

  const clearFailedRecipients = async () => {
    const jobId = String(failedRecipientsJobIdRef.current || '');
    if (!jobId || !failedRecipientsCount || clearingFailedRecipients || !window.confirm(
      `Clear ${failedRecipientsCount} failed recipient${failedRecipientsCount === 1 ? '' : 's'} from this job's export list? Sending history and Failed statuses will be preserved.`,
    )) return;
    if (failedRecipientsRefreshTimerRef.current) {
      clearTimeout(failedRecipientsRefreshTimerRef.current);
      failedRecipientsRefreshTimerRef.current = null;
    }
    failedRecipientsRequestRevisionRef.current += 1;
    setFailedRecipients([]);
    setFailedRecipientsCount(0);
    setFailedRecipientsPage(1);
    setFailedRecipientsTotalPages(1);
    setFailedRecipientsError('');
    setFailedRecipientsNotice('');
    setLoadingFailedRecipients(false);
    setClearingFailedRecipients(true);
    try {
      const response = await axios.post(
        `/composition/sending-jobs/${jobId}/failed-recipients/clear`,
      );
      if (String(failedRecipientsJobIdRef.current) === jobId) {
        failedRecipientsRequestRevisionRef.current += 1;
        setFailedRecipients(response.data?.recipients || []);
        setFailedRecipientsCount(response.data?.count || 0);
        setFailedRecipientsNotice('Failed recipient list cleared. Sending history was preserved.');
        setFailedRecipientsRefresh((current) => current + 1);
      }
      toast.success('Failed recipient list cleared. Sending history was preserved.');
    } catch (error) {
      console.error('[EmailDashboard] Failed to clear failed recipients:', error?.message || error);
      if (String(failedRecipientsJobIdRef.current) === jobId) {
        setFailedRecipientsError(error?.response?.data?.error || 'Unable to clear failed recipients.');
        setFailedRecipientsRefresh((current) => current + 1);
      }
      toast.error(error?.response?.data?.error || 'Unable to clear failed recipients.');
    } finally {
      setClearingFailedRecipients(false);
    }
  };

  const setLogTab = (tab) => {
    setActiveLogTab(tab);
  };

  const buildPageNumbers = (current, total) => {
    const delta = 2;
    const pages = [];
    let start = Math.max(1, current - delta);
    let end = Math.min(total, current + delta);

    if (end - start < delta * 2) {
      start = Math.max(1, Math.min(start, total - delta * 2));
      end = Math.min(total, Math.max(end, delta * 2 + 1));
    }

    for (let i = start; i <= end; i += 1) {
      pages.push(i);
    }
    return pages;
  };

  const metricWorkers = jobMetrics?.workers || [];
  const metricStartedAt = jobMetrics?.startedAt ? new Date(jobMetrics.startedAt).getTime() : 0;
  const metricElapsedMs = metricStartedAt ? Math.max(1, Date.now() - metricStartedAt) : 0;
  const metricProcessed = jobMetrics?.totalProcessed ?? (
    sentCount + failedCount + (jobMetrics?.uncertain || 0) + (jobMetrics?.cancelled || 0)
  );
  const averageSpeedPerMinute = metricElapsedMs ? (metricProcessed * 60000) / metricElapsedMs : 0;
  const recentProcessed = (jobMetrics?.recipientTimestamps || []).filter((timestamp) => {
    const time = new Date(timestamp).getTime();
    return Number.isFinite(time) && Date.now() - time <= 60000;
  }).length;
  const idleThreadCount = metricWorkers.filter((worker) => worker.status === 'Idle').length;
  const waitingThreadCount = metricWorkers.filter((worker) => worker.status === 'Waiting').length;
  const completedThreadCount = metricWorkers.filter((worker) => worker.status === 'Completed').length;
  const failedThreadCount = metricWorkers.filter((worker) => worker.status === 'Failed').length;
  const smtpSendingSettings = (settings?.smtp || []).find((config) => config.enabled !== false) || {};
  const configuredDelayMs = smtpSendingSettings.sendingDelayEnabled
    ? Number(smtpSendingSettings.randomizedDelayEnabled ? smtpSendingSettings.minimumDelay : smtpSendingSettings.sendingDelay) *
      (smtpSendingSettings.sendingDelayUnit === 'milliseconds' ? 1 : 1000)
    : 0;
  const nextEligibleAt = jobMetrics?.lastSubmissionAt && configuredDelayMs
    ? new Date(new Date(jobMetrics.lastSubmissionAt).getTime() + configuredDelayMs)
    : null;

  return (
    <div className="max-w-4xl mx-auto py-8">
      {showSettings ? (
        loadingSettings ? (
          <div>Loading settings...</div>
        ) : (
          <EmailSettings onSave={handleSaveSettings} onCancel={() => setShowSettings(false)} initialSettings={settings} />
        )
      ) : (
        <>
          <EmailCompose
            onSend={handleSend}
            onJobControl={controlSendingJob}
            onOpenSettings={() => setShowSettings(true)}
            activeJobId={currentJobId}
            activeJobState={jobMetrics?.operationState}
            activeJobSummary={{ total: queuedTotal, successful: sentCount, failed: failedCount }}
            fromEmailDefault={settings?.fromEmail || ''}
            subjectMode={settings?.subjectMode || 'Manual'}
            fromNameSelectionMode={settings?.fromNameSelectionMode || settings?.fromEmailSelectionMode || 'Manual'}
          />

          <section className="mt-6 rounded border bg-white p-4" aria-labelledby="failed-recipients-heading">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0 flex-1">
                <h2 id="failed-recipients-heading" className="text-sm font-semibold">Failed Recipients</h2>
                <label htmlFor="failed-recipients-job" className="mt-2 block text-xs text-gray-600">
                  Failed email addresses
                </label>
                <select
                  id="failed-recipients-job"
                  aria-label="Failed email addresses"
                  value=""
                  onChange={() => {}}
                  disabled={failedRecipients.length === 0}
                  className="mt-1 w-full rounded border border-gray-300 bg-white px-2 py-2 text-sm sm:max-w-xl"
                >
                  {failedRecipients.length === 0 ? (
                    <option value="">No failed recipients</option>
                  ) : failedRecipients.map((address) => (
                    <option key={address} value={address}>
                      {address}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                {['Completed', 'Failed', 'Cancelled', 'Partially Cancelled'].includes(failedRecipientsJobStatus) && failedRecipientsCount > 0 && (
                <button
                  type="button"
                  onClick={downloadFailedRecipients}
                  disabled={!failedRecipientsJobId || loadingFailedRecipients || downloadingFailedRecipients || clearingFailedRecipients || !!failedRecipientsError}
                  className="rounded bg-gray-800 px-3 py-2 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {downloadingFailedRecipients ? 'Preparing TXT...' : 'Download Failed TXT'}
                </button>
                )}
                <button
                  type="button"
                  onClick={clearFailedRecipients}
                  disabled={!failedRecipientsCount || loadingFailedRecipients || clearingFailedRecipients || downloadingFailedRecipients}
                  className="rounded bg-red-600 px-3 py-2 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {clearingFailedRecipients ? 'Clearing...' : 'Clear Failed List'}
                </button>
              </div>
            </div>
            <p className="mt-2 text-xs text-gray-600">
              {failedRecipientsError || (loadingFailedRecipients
                ? 'Loading failed recipients...'
                : failedRecipientsNotice || `${failedRecipientsCount} final failed recipient${failedRecipientsCount === 1 ? '' : 's'}. Successful, processing, cancelled, deferred, and uncertain recipients are excluded. Clearing this list preserves sending history.`)}
            </p>
            {failedRecipients.length > 0 && (
              <ul className="mt-2 max-h-32 overflow-y-auto text-xs text-red-700">
                {failedRecipients.map((address) => <li key={address}>{address}</li>)}
              </ul>
            )}
            {failedRecipientsTotalPages > 1 && (
              <div className="mt-2 flex items-center justify-end gap-3 text-xs">
                <button
                  type="button"
                  aria-label="Previous failed recipient page"
                  disabled={failedRecipientsPage <= 1 || loadingFailedRecipients}
                  onClick={() => setFailedRecipientsPage((page) => Math.max(1, page - 1))}
                  className="rounded border px-2 py-1 disabled:opacity-50"
                >
                  Previous
                </button>
                <span>Page {failedRecipientsPage} of {failedRecipientsTotalPages}</span>
                <button
                  type="button"
                  aria-label="Next failed recipient page"
                  disabled={failedRecipientsPage >= failedRecipientsTotalPages || loadingFailedRecipients}
                  onClick={() => setFailedRecipientsPage((page) => Math.min(failedRecipientsTotalPages, page + 1))}
                  className="rounded border px-2 py-1 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            )}
          </section>
          
          {/* Live sending progress */}
          {queuedTotal > 0 && (
            <div className="mt-6 p-4 bg-gray-50 border rounded">
              <div className="flex items-center justify-between mb-2">
                <div className="text-sm font-semibold">Live Sending Progress</div>
                <div className="text-sm text-gray-600">
                  {jobMetrics?.operationState || 'Ready'} · {sentCount}/{queuedTotal} accepted
                </div>
              </div>
              <div className="w-full bg-gray-200 h-3 rounded overflow-hidden">
                <div
                  className="bg-green-500 h-3"
                  style={{ width: `${Math.round((sentCount / (queuedTotal || 1)) * 100)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-gray-600 mt-2">
                <div>Total: {queuedTotal}</div>
                <div>Accepted: {sentCount}</div>
                <div>Failed: {failedCount}</div>
                <div>Pending: {jobMetrics?.pending ?? remainingCount}</div>
                <div>Processing: {jobMetrics?.processing || 0}</div>
                <div>Retrying: {jobMetrics?.retrying || 0}</div>
                <div>Deferred: {jobMetrics?.deferred || 0}</div>
                <div>Uncertain: {jobMetrics?.uncertain || 0}</div>
                <div>Cancelled: {jobMetrics?.cancelled || 0}</div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-gray-700 md:grid-cols-3">
                <div>Threads: {jobMetrics?.configuredThreads || 1} configured / {jobMetrics?.activeThreads || 0} active / {idleThreadCount} idle / {waitingThreadCount} waiting / {completedThreadCount} completed / {failedThreadCount} errors</div>
                <div>Active SMTP send slots: {jobMetrics?.currentConnections || 0} / {jobMetrics?.maxConcurrentConnections || 1}</div>
                <div>Processed: {metricProcessed}</div>
                <div>Current speed: {recentProcessed} emails/min</div>
                <div>Average speed: {averageSpeedPerMinute.toFixed(1)} emails/min</div>
                <div>Processing time: {((jobMetrics?.totalProcessingMs || 0) / 1000).toFixed(1)} seconds</div>
                <div>SMTP submission time: {((jobMetrics?.smtpSendMsTotal || 0) / 1000).toFixed(1)} seconds</div>
                <div>Queue wait: {((jobMetrics?.queueWaitMs || 0) / 1000).toFixed(1)} seconds</div>
                <div>Retry attempts: {jobMetrics?.retryCount || 0}</div>
                <div>Configured delay: {configuredDelayMs ? `${(configuredDelayMs / 1000).toFixed(1)} seconds` : 'Disabled'}</div>
                <div>Next eligible submission: {nextEligibleAt ? nextEligibleAt.toLocaleTimeString() : 'Not scheduled'}</div>
              </div>
              {metricWorkers.length > 0 && (
                <div className="mt-3 text-xs">
                  <div className="font-semibold">Thread monitor</div>
                  <ul className="mt-1 max-h-24 overflow-y-auto">
                    {metricWorkers.map((worker, index) => (
                      <li key={worker.workerId || index}>
                        Thread {index + 1}: {worker.status || 'Idle'}
                        {worker.recipient ? ` — ${worker.recipient}` : ''}
                        {Number.isFinite(worker.processedCount) ? ` (${worker.processedCount} processed)` : ''}
                        {worker.error ? ` — ${worker.error}` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {liveActivities.length > 0 && (
                <div className="mt-3 text-xs">
                  <div className="font-semibold">Recent activity</div>
                  <ul className="list-disc ml-5 mt-1 max-h-32 overflow-y-auto">
                    {liveActivities.map((act) => (
                      <li key={act.email} className={`${act.status === 'Failed' ? 'text-red-600' : act.status === 'Processing' ? 'text-blue-700' : 'text-gray-800'}`}>
                        <span className="font-medium">{act.email}</span>
                        {act.subject ? <span className="mx-1">— {act.subject.length > 60 ? act.subject.substring(0, 57) + '...' : act.subject}</span> : null}
                        <span className="ml-2 text-xs text-gray-500">{act.sentAt ? new Date(act.sentAt).toLocaleTimeString() : ''}</span>
                        <span className="ml-2">
                          {act.status === 'Failed' ? `Failed: ${act.error || 'error'}` : act.status === 'Sent' ? 'Sent' : act.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {currentJobId && jobMetrics?.recipientStorageVersion === 2 && (
                <div className="mt-4 border-t pt-3 text-xs">
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-semibold">Campaign recipients</div>
                    <div className="flex items-center gap-2">
                      <span>{recipientPageCount.toLocaleString()} total · Page {recipientPage} of {recipientPageTotalPages}</span>
                      <button
                        type="button"
                        aria-label="Previous recipient page"
                        disabled={recipientPage <= 1}
                        onClick={() => setRecipientPage((page) => Math.max(1, page - 1))}
                        className="rounded border px-2 py-1 disabled:opacity-50"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        aria-label="Next recipient page"
                        disabled={recipientPage >= recipientPageTotalPages}
                        onClick={() => setRecipientPage((page) => Math.min(recipientPageTotalPages, page + 1))}
                        className="rounded border px-2 py-1 disabled:opacity-50"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                  <ul className="mt-2 max-h-40 overflow-y-auto">
                    {recipientPageRows.map((recipient) => (
                      <li key={recipient._id || recipient.recipient} className="flex justify-between gap-3 py-1">
                        <span className="truncate">{recipient.recipient}</span>
                        <span className={recipient.status === 'Failed' ? 'text-red-600' : recipient.status === 'Processing' ? 'text-blue-700' : 'text-gray-600'}>
                          {recipient.status}
                          {recipient.error ? `: ${recipient.error}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          <div className="mt-10">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLogTab('email')}
                  className={`px-3 py-1 rounded text-sm font-semibold ${activeLogTab === 'email' ? 'bg-black text-white' : 'bg-gray-100 text-gray-700'}`}
                >
                  Email Activity
                </button>
                <button
                  type="button"
                  onClick={() => setLogTab('smtp')}
                  className={`px-3 py-1 rounded text-sm font-semibold ${activeLogTab === 'smtp' ? 'bg-black text-white' : 'bg-gray-100 text-gray-700'}`}
                >
                  SMTP Failover
                </button>
              </div>
              <button
                onClick={activeLogTab === 'smtp' ? handleClearSmtpLogs : handleClearLogs}
                className="bg-red-500 text-white px-3 py-1 rounded text-sm"
              >
                Clear
              </button>
            </div>
            <div className="overflow-x-auto border border-gray-200 rounded-lg">
              {activeLogTab === 'email' ? (
                loadingLogs ? (
                  <div className="p-6 text-center text-gray-600">Loading email logs...</div>
                ) : (
                  <>
                    <table className="w-full bg-white text-sm sm:text-base">
                    <thead className="bg-gray-100 border-b border-gray-300">
                      <tr>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">To</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">BCC</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Subject</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Date</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">SMTP</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Status</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logs.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="text-center py-6 text-gray-500 text-sm">No emails sent yet.</td>
                        </tr>
                      ) : (
                        logs.map((log, idx) => (
                          <tr key={idx} className="border-b border-gray-200 hover:bg-gray-50 transition">
                            <td className="px-3 sm:px-4 py-3 text-gray-900 font-medium text-xs sm:text-sm">{(log.to || []).join(', ')}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{(log.bcc || []).join(', ')}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm max-w-xs truncate">{log.subject}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{new Date(log.sentAt).toLocaleString()}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{log.smtpUsed || '—'}</td>
                            <td className={`px-3 sm:px-4 py-3 font-semibold text-xs sm:text-sm ${log.status === 'Success' ? 'text-green-600' : 'text-red-600'}`}>{log.status}</td>
                            <td className="px-3 sm:px-4 py-3 text-red-500 text-xs sm:text-sm max-w-xs truncate">{log.error}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                  <div className="bg-gray-50 border-t border-gray-200 p-3 sm:p-4 space-y-3 sm:space-y-0">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="text-xs sm:text-sm text-gray-600">
                        Showing <span className="font-semibold">{logs.length}</span> of <span className="font-semibold">{emailPagination.total || 0}</span> entries
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                        <label className="text-gray-700 font-medium">Rows:</label>
                        <select
                          value={emailLimit}
                          onChange={(e) => {
                            setEmailLimit(Number(e.target.value));
                            setEmailPage(1);
                          }}
                          className="border border-gray-300 rounded px-2 py-1 bg-white text-gray-900"
                        >
                          {[10, 25, 50, 100].map((size) => (
                            <option key={size} value={size}>{size}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-center sm:justify-end gap-1 sm:gap-2">
                      <button
                        onClick={() => setEmailPage(Math.max(1, emailPage - 1))}
                        disabled={emailPage === 1}
                        className="px-2 sm:px-3 py-2 rounded bg-gray-200 text-gray-900 text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-300 transition"
                      >
                        ← Prev
                      </button>
                      {buildPageNumbers(emailPage, emailPagination.totalPages || 1).map((page) => (
                        <button
                          key={page}
                          onClick={() => setEmailPage(page)}
                          className={`px-2 sm:px-3 py-2 rounded text-xs sm:text-sm font-medium transition ${
                            page === emailPage 
                              ? 'bg-black text-white' 
                              : 'bg-gray-200 text-gray-900 hover:bg-gray-300'
                          }`}
                        >
                          {page}
                        </button>
                      ))}
                      <button
                        onClick={() => setEmailPage(Math.min(emailPagination.totalPages || 1, emailPage + 1))}
                        disabled={emailPage >= (emailPagination.totalPages || 1)}
                        className="px-2 sm:px-3 py-2 rounded bg-gray-200 text-gray-900 text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-300 transition"
                      >
                        Next →
                      </button>
                    </div>
                  </div>
                  </>
                )
              ) : (
                loadingSmtpLogs ? (
                  <div className="p-6 text-center text-gray-600">Loading SMTP logs...</div>
                ) : (
                  <>
                    <table className="w-full bg-white text-sm sm:text-base">
                    <thead className="bg-gray-100 border-b border-gray-300">
                      <tr>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Date</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Action</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">SMTP</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Host</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Recipients</th>
                        <th className="px-3 sm:px-4 py-3 text-left font-semibold text-gray-900">Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {smtpLogs.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="text-center py-6 text-gray-500 text-sm">No SMTP failover logs yet.</td>
                        </tr>
                      ) : (
                        smtpLogs.map((log, idx) => (
                          <tr key={idx} className="border-b border-gray-200 hover:bg-gray-50 transition">
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{new Date(log.createdAt).toLocaleString()}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{log.action}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{log.smtpName || '—'}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{log.smtpHost ? `${log.smtpHost}:${log.smtpPort}` : '—'}</td>
                            <td className="px-3 sm:px-4 py-3 text-gray-700 text-xs sm:text-sm">{log.recipientCount || 0}</td>
                            <td className="px-3 sm:px-4 py-3 text-red-500 text-xs sm:text-sm max-w-xs truncate">{log.error}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                  <div className="bg-gray-50 border-t border-gray-200 p-3 sm:p-4 space-y-3 sm:space-y-0">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="text-xs sm:text-sm text-gray-600">
                        Showing <span className="font-semibold">{smtpLogs.length}</span> of <span className="font-semibold">{smtpPagination.total || 0}</span> entries
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                        <label className="text-gray-700 font-medium">Rows:</label>
                        <select
                          value={smtpLimit}
                          onChange={(e) => {
                            setSmtpLimit(Number(e.target.value));
                            setSmtpPage(1);
                          }}
                          className="border border-gray-300 rounded px-2 py-1 bg-white text-gray-900"
                        >
                          {[10, 25, 50, 100].map((size) => (
                            <option key={size} value={size}>{size}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-center sm:justify-end gap-1 sm:gap-2">
                      <button
                        onClick={() => setSmtpPage(Math.max(1, smtpPage - 1))}
                        disabled={smtpPage === 1}
                        className="px-2 sm:px-3 py-2 rounded bg-gray-200 text-gray-900 text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-300 transition"
                      >
                        ← Prev
                      </button>
                      {buildPageNumbers(smtpPage, smtpPagination.totalPages || 1).map((page) => (
                        <button
                          key={page}
                          onClick={() => setSmtpPage(page)}
                          className={`px-2 sm:px-3 py-2 rounded text-xs sm:text-sm font-medium transition ${
                            page === smtpPage 
                              ? 'bg-black text-white' 
                              : 'bg-gray-200 text-gray-900 hover:bg-gray-300'
                          }`}
                        >
                          {page}
                        </button>
                      ))}
                      <button
                        onClick={() => setSmtpPage(Math.min(smtpPagination.totalPages || 1, smtpPage + 1))}
                        disabled={smtpPage >= (smtpPagination.totalPages || 1)}
                        className="px-2 sm:px-3 py-2 rounded bg-gray-200 text-gray-900 text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-300 transition"
                      >
                        Next →
                      </button>
                    </div>
                  </div>
                  </>
                )
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
