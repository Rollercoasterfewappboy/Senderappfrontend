import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import axios from '../../utils/apiClient';
import toast from 'react-hot-toast';
import { getPublicIP } from '../../utils/ipHelper';
import { io as ioClient } from 'socket.io-client';
import SmsPlaceholderInsertModal from '../../components/common/SmsPlaceholderInsertModal';

const SENT_SMS_STATUSES = new Set(['Sent', 'Submitted', 'Delivered', 'Accepted', 'Success']);
const FAILED_SMS_STATUSES = new Set(['Failed']);

function toSmsActivity(recipient) {
  const status = recipient.status === 'Processing' || recipient.status === 'sending'
    ? 'Sending'
    : recipient.status || 'Queued';
  return {
    recipient: recipient.recipient,
    message: recipient.message || '(live)',
    status,
    success: SENT_SMS_STATUSES.has(status) ? true : FAILED_SMS_STATUSES.has(status) ? false : undefined,
    providerMessageId: recipient.providerMessageId || recipient.id || '-',
    error: recipient.error || null,
    sentAt: recipient.sentAt || recipient.processedAt || null,
  };
}

function upsertSmsActivities(previous, incoming) {
  const statusRank = { Queued: 0, Sending: 1, Submitted: 2, Sent: 2, Delivered: 2, Accepted: 2, Success: 2, Failed: 2, Unknown: 2, Cancelled: 2 };
  const activities = [...previous];
  for (const activity of incoming) {
    if (!activity?.recipient) continue;
    const index = activities.findIndex((item) => item.recipient === activity.recipient);
    if (index < 0) {
      activities.unshift(activity);
      continue;
    }
    if ((statusRank[activities[index].status] || 0) > (statusRank[activity.status] || 0)) continue;
    activities[index] = { ...activities[index], ...activity };
  }
  return activities;
}

export default function SmsCompose() {
  const [numbers, setNumbers] = useState('');
  const [showPlaceholderModal, setShowPlaceholderModal] = useState(false);
  const [smsPlaceholderCategories, setSmsPlaceholderCategories] = useState({});
  const [smsPlaceholderSet, setSmsPlaceholderSet] = useState(new Set());
  const [placeholderLoadError, setPlaceholderLoadError] = useState(null);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [status, setStatus] = useState(null);
  const [logs, setLogs] = useState([]);
  const [ipAuthError, setIpAuthError] = useState(null);
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [smsPage, setSmsPage] = useState(1);
  const [smsLimit, setSmsLimit] = useState(25);
  const [smsPagination, setSmsPagination] = useState({ total: 0, page: 1, limit: 25, totalPages: 0 });
  const smsPageRef = useRef(smsPage);
  const smsLimitRef = useRef(smsLimit);
  // Delivery report returned from backend after an SMS send attempt
  const [deliveryReport, setDeliveryReport] = useState(null);
  // Live send progress
  const [queuedTotal, setQueuedTotal] = useState(0);
  const [sentCount, setSentCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [remainingCount, setRemainingCount] = useState(0);
  const [liveActivities, setLiveActivities] = useState([]);
  const [currentJobId, setCurrentJobId] = useState(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const draftDirtyRef = useRef(false);
  const draftDataRef = useRef({});
  const draftSaveQueueRef = useRef(Promise.resolve());
  const latestDraftRef = useRef(null);
  const hydratedRef = useRef(false);
  const draftClearedRef = useRef(false);

  const markDraftDirty = () => {
    draftDirtyRef.current = true;
    draftClearedRef.current = false;
  };

  const buildDraftData = () => ({
    ...draftDataRef.current,
    numbers,
    message,
    savedAt: Math.max(Date.now(), (Number(draftDataRef.current.savedAt) || 0) + 1),
  });

  const persistDraft = (data) => {
    if (draftClearedRef.current) return;
    try {
      localStorage.setItem('inboxguaranteed-sms-draft', JSON.stringify(data));
    } catch (error) {
      console.warn('[SmsCompose] Unable to save local SMS draft:', error?.message || error);
    }
    draftSaveQueueRef.current = draftSaveQueueRef.current
      .then(() => draftClearedRef.current
        ? undefined
        : axios.put('/composition/drafts/active/sms', {
          title: data.message?.slice(0, 80) || '',
          data,
        }))
      .catch((error) => {
        console.warn('[SmsCompose] Unable to sync SMS draft:', error?.message || error);
      });
  };

  useEffect(() => {
    let cancelled = false;
    axios.get('/composition/sending-jobs').then((response) => {
      if (cancelled) return;
      const activeJob = (response.data?.jobs || []).find((job) =>
        job.channel === 'sms' &&
        ['Pending', 'Queued', 'Processing', 'Cancellation Requested'].includes(job.status)
      );
      if (activeJob) {
        setSending(true);
        setCurrentJobId(activeJob._id);
      }
    }).catch((error) => {
      console.warn('[SmsCompose] Failed to restore active SMS progress:', error?.message || error);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let localDraft = null;
      try {
        localDraft = JSON.parse(localStorage.getItem('inboxguaranteed-sms-draft') || 'null');
      } catch (error) {
        console.warn('[SmsCompose] Unable to read local SMS draft:', error?.message || error);
      }

      let serverDraft = null;
      try {
        const response = await axios.get('/composition/drafts/active/sms');
        const draft = response.data?.draft;
        if (draft) {
          serverDraft = {
            data: draft.data || {},
            savedAt: Number(draft.data?.savedAt) || new Date(draft.updatedAt || draft.createdAt || 0).getTime(),
          };
        }
      } catch (error) {
        console.warn('[SmsCompose] Unable to load server SMS draft:', error?.message || error);
      }

      if (cancelled) return;
      const localSavedAt = Number(localDraft?.savedAt) || 0;
      const serverSavedAt = Number(serverDraft?.savedAt) || 0;
      const data = localDraft && (!serverDraft || localSavedAt > serverSavedAt)
        ? localDraft
        : serverDraft?.data || localDraft;
      if (data && !draftDirtyRef.current) {
        draftDataRef.current = data;
        setNumbers(data.numbers || '');
        setMessage(data.message || '');
      }
      hydratedRef.current = true;
      setDraftLoaded(true);
    })();
    return () => { cancelled = true; };
  }, []);

  useLayoutEffect(() => {
    if (!draftLoaded || draftClearedRef.current) return undefined;
    const data = buildDraftData();
    draftDataRef.current = data;
    latestDraftRef.current = data;
    try {
      localStorage.setItem('inboxguaranteed-sms-draft', JSON.stringify(data));
    } catch (error) {
      console.warn('[SmsCompose] Unable to save local SMS draft:', error?.message || error);
    }
    const timer = setTimeout(() => {
      persistDraft(data);
    }, 700);
    return () => clearTimeout(timer);
  }, [draftLoaded, numbers, message]);

  useEffect(() => () => {
    if (hydratedRef.current && !draftClearedRef.current && latestDraftRef.current) persistDraft(latestDraftRef.current);
  }, []);

  useEffect(() => {
    if (!currentJobId) return undefined;
    let stopped = false;
    let polling = false;
    const poll = async () => {
      if (stopped || polling) return;
      polling = true;
      try {
        const res = await axios.get(`/composition/sending-jobs/${currentJobId}`);
        const job = res.data?.job;
        if (!job || stopped) return;
        const recipients = (job.recipients || []).map(toSmsActivity);
        const uniqueRecipients = [...new Map(
          recipients.filter((recipient) => recipient.recipient).map((recipient) => [recipient.recipient, recipient])
        ).values()];
        const successful = uniqueRecipients.filter((recipient) => SENT_SMS_STATUSES.has(recipient.status)).length;
        const failed = uniqueRecipients.filter((recipient) => FAILED_SMS_STATUSES.has(recipient.status)).length;
        const total = uniqueRecipients.length;
        setQueuedTotal(total);
        setSentCount(successful);
        setFailedCount(failed);
        setRemainingCount(Math.max(0, total - successful - failed));
        setLiveActivities((previous) => upsertSmsActivities(previous, uniqueRecipients));
        const terminal = ['Completed', 'Failed', 'Cancelled', 'Partially Cancelled'].includes(job.status);
        if (terminal) {
          setDeliveryReport({ total, successful, failed });
          setSending(false);
          if (job.status === 'Cancelled' || job.status === 'Partially Cancelled') {
            setCancelled(true);
            setStatus({ success: false, error: 'Sending cancelled.' });
          } else if (job.status === 'Failed') {
            setStatus({ success: false, error: job.error || 'SMS sending failed.' });
          }
          stopped = true;
          setCurrentJobId(null);
        }
      } catch (error) {
        console.warn('[SmsCompose] Failed to refresh sending job progress:', error?.message || error);
      } finally {
        polling = false;
      }
    };
    poll();
    const timer = setInterval(poll, 1200);
    return () => { stopped = true; clearInterval(timer); };
  }, [currentJobId]);

  useEffect(() => {
    smsPageRef.current = smsPage;
  }, [smsPage]);

  useEffect(() => {
    smsLimitRef.current = smsLimit;
  }, [smsLimit]);

  useEffect(() => {
    const fetchPlaceholders = async () => {
      try {
        const res = await axios.get('/sms/placeholders');
        if (res.data?.success && res.data.placeholders) {
          setSmsPlaceholderCategories(res.data.placeholders);
          const allPlaceholders = Object.values(res.data.placeholders).flat().map(item => item.placeholder.toLowerCase());
          setSmsPlaceholderSet(new Set(allPlaceholders));
        }
      } catch (error) {
        console.warn('[SmsCompose] Failed to load SMS placeholders:', error?.message || error);
        setPlaceholderLoadError('Unable to load SMS placeholder definitions.');
      }
    };
    fetchPlaceholders();
  }, []);

  const detectPlaceholders = (text) => {
    if (!text || typeof text !== 'string') return [];
    const regex = /(\{[A-Za-z0-9_]+(?:\|[^}]+)?\}|\[[A-Za-z0-9_]+(?:\|[^\]]+)?\])/g;
    const placeholders = new Set();
    let match;
    while ((match = regex.exec(text)) !== null) {
      placeholders.add(match[0]);
    }
    return [...placeholders];
  };

  const isValidSmsPlaceholder = (placeholder) => {
    if (!placeholder || typeof placeholder !== 'string') return false;
    return smsPlaceholderSet.size === 0 || smsPlaceholderSet.has(placeholder.toLowerCase());
  };

  const handleInsertPlaceholder = (placeholder) => {
    setMessage((prev) => prev + placeholder);
  };

  useEffect(() => {
    // Setup Socket.IO listener for real-time SMS progress
    let socket;
    let disposed = false;
    (async () => {
      try {
        const profileRes = await axios.get('/api/auth/profile');
        if (disposed) return;
        const userId = profileRes.data?.user?._id;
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
          console.warn('[SmsCompose] Socket connect_error:', err?.message || err);
        });
        socket.on('connect_failed', (err) => {
          console.warn('[SmsCompose] Socket connect_failed:', err?.message || err);
        });
        socket.on('error', (err) => {
          console.warn('[SmsCompose] Socket error:', err?.message || err);
        });

        socket.on('sms-send-progress', (data) => {
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(typeof data.remaining === 'number' ? data.remaining : Math.max(0, (data.total || 0) - ((data.successful || 0) + (data.failed || 0))));
          if (data.last) {
            const last = toSmsActivity(data.last);
            if (data.last.success === true) last.status = data.last.status || 'Sent';
            if (data.last.success === false) last.status = 'Failed';
            setLiveActivities((prev) => upsertSmsActivities(prev, [last]));

            // Optimistically prepend or update logs when on first page for instant visibility
            setLogs((prevLogs) => {
              try {
                if (smsPageRef.current !== 1) return prevLogs;

                const liveLog = {
                  recipient: last.recipient || '',
                  message: last.message,
                  status: last.status,
                  createdAt: last.sentAt,
                  providerMessageId: last.providerMessageId,
                  error: last.error,
                };

                // Update the same recipient row as its provider status changes.
                const existingIdx = prevLogs.findIndex(l => l.recipient === liveLog.recipient);
                if (existingIdx !== -1) {
                  const copy = prevLogs.slice();
                  copy[existingIdx] = liveLog;
                  return copy;
                }

                const newLogs = [liveLog, ...prevLogs];
                return newLogs.slice(0, smsLimitRef.current);
              } catch (e) {
                return prevLogs;
              }
            });

            setSmsPagination((p) => ({ ...p, total: (p.total || 0) + (smsPageRef.current === 1 ? 1 : 0) }));
          }
        });

        socket.on('sms-send-complete', (data) => {
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(typeof data.remaining === 'number' ? data.remaining : Math.max(0, (data.total || 0) - ((data.successful || 0) + (data.failed || 0))));
          fetchLogs(smsPageRef.current, smsLimitRef.current);
          setSending(false);
        });
        socket.on('sms-send-cancelled', (data) => {
          setCancelled(true);
          setSending(false);
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(Math.max(0, (data.total || 0) - ((data.successful || 0) + (data.failed || 0))));
          setStatus({ success: false, error: 'Sending cancelled.' });
          fetchLogs(smsPageRef.current, smsLimitRef.current);
        });
        socket.on('sms-send-start', (data) => {
          setQueuedTotal(data.total || 0);
          setSentCount(data.successful || 0);
          setFailedCount(data.failed || 0);
          setRemainingCount(typeof data.remaining === 'number' ? data.remaining : (data.total || 0));
          if (Array.isArray(data.recipients)) {
            setLiveActivities(data.recipients.map(toSmsActivity));
          } else setLiveActivities([]);
        });
        if (!disposed) socket.connect();
      } catch (e) {
        if (!disposed) console.warn('[SmsCompose] Socket setup failed:', e.message || e);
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
    fetchLogs(smsPage, smsLimit);
  }, [smsPage, smsLimit]);

  // Clear delivery report when user edits fields
  useEffect(() => {
    setDeliveryReport(null);
    setStatus(null);
  }, [numbers, message]);

  const fetchLogs = async (page = smsPage, limit = smsLimit) => {
    setLoadingLogs(true);
    try {
      const res = await axios.get('/sms/logs', { params: { page, limit } });
      setLogs(res.data.logs || []);
      setSmsPagination(res.data.pagination || { total: 0, page, limit, totalPages: 0 });
    } catch (err) {
      console.error('Failed to load SMS logs', err?.message || err);
      setLogs([]);
    }
    setLoadingLogs(false);
  };

  const charCount = message.length;
  const partSize = 160;
  const parts = Math.max(1, Math.ceil(charCount / partSize));

  const handleCancelSend = async () => {
    if (!sending) return;
    try {
      setCancelled(true);
      setStatus({ success: false, error: 'Stopping send…' });
      await axios.post('/sms/cancel', { jobId: currentJobId });
      setStatus({ success: false, error: 'Sending cancelled.' });
    } catch (err) {
      setStatus({ success: false, error: err.message || 'Failed to cancel sending.' });
    }
  };

  const handleClearComposition = async () => {
    if (!window.confirm('Are you sure you want to clear this SMS composition? All entered message information and selected recipients will be permanently removed.')) return;
    setNumbers('');
    setMessage('');
    draftDirtyRef.current = true;
    draftClearedRef.current = true;
    latestDraftRef.current = null;
    setStatus(null);
    setDeliveryReport(null);
    try { localStorage.removeItem('inboxguaranteed-sms-draft'); } catch (_) {}
    draftSaveQueueRef.current = draftSaveQueueRef.current
      .then(() => axios.delete('/composition/drafts/active/sms'))
      .catch((error) => {
        console.warn('[SmsCompose] Unable to clear saved SMS draft:', error?.message || error);
        setStatus({ success: false, error: 'The composition was cleared locally, but the saved draft could not be deleted from the server.' });
      });
  };

  const handleSend = async () => {
    if (sending) return;
    setSending(true);
    setCancelled(false);
    setStatus(null);
    setDeliveryReport(null);
    // Reset progress tracking for new send
    setQueuedTotal(0);
    setSentCount(0);
    setFailedCount(0);
    setRemainingCount(0);
    setLiveActivities([]);
    let backgroundJobQueued = false;
    try {
      if (!numbers.trim()) throw new Error('Please enter at least one phone number');
      if (!message.trim()) throw new Error('Message is required');
      // Prevent HTML
      if (/<[^>]+>/.test(message)) throw new Error('HTML or tags are not allowed in SMS messages');

      // Fetch user's public IP for validation
      let clientPublicIP;
      try {
        clientPublicIP = await getPublicIP({ forceRefresh: true });
      } catch (ipError) {
        console.error('Failed to fetch public IP:', ipError);
        throw new Error('Unable to verify your IP address. Please check your internet connection and try again.');
      }

      const detectedPlaceholders = detectPlaceholders(message);
    const invalidPlaceholders = detectedPlaceholders.filter((ph) => !isValidSmsPlaceholder(ph));
    if (invalidPlaceholders.length > 0) {
      throw new Error(`Unsupported placeholder(s): ${invalidPlaceholders.join(', ')}`);
    }

    const res = await axios.post('/sms/send', { 
        numbers, 
        message,
        idempotencyKey: `${Date.now()}-${Math.random().toString(36).slice(2)}`
      }, {
        headers: {
          'x-user-public-ip': clientPublicIP  // Backend expects this header for IP validation
        },
        timeout: 30000
      });
      if (res.data?.jobId) {
        backgroundJobQueued = true;
        setCurrentJobId(res.data.jobId);
        setQueuedTotal(res.data.total || 0);
        setSentCount(0);
        setFailedCount(0);
        setRemainingCount(res.data.total || 0);
        setSmsPage(1);
        return;
      }
      if (res.data.summary) {
        setDeliveryReport(res.data.summary);
      }
      if (res.data.cancelled) {
        setCancelled(true);
        setStatus({ success: false, error: 'Sending cancelled.' });
        setIpAuthError(null);
        return;
      }
      if (!res.data.success) {
        // If backend returned structured IP auth details, surface them instead of throwing a generic error
        const ipDetails = res.data?.detectedIp || res.data?.authorizedIps || res.data?.allowedIps || res.data?.reason ? {
          detectedIp: res.data.detectedIp,
          authorizedIps: res.data.authorizedIps || res.data.allowedIps,
          reason: res.data.reason || res.data.message,
        } : null;

        if (ipDetails) {
          setIpAuthError(ipDetails);
          setStatus({ success: false, error: ipDetails.reason || 'IP Authorization Failed', details: ipDetails });
          // Do not throw a generic error; return early so UI can render structured details
          setSending(false);
          return;
        }

        // Fallback: set status with server-provided error message
        setStatus({ success: false, error: res.data.error || res.data.message || 'Failed to send SMS' });
        setIpAuthError(null);
        setSending(false);
        return;
      }
      setStatus({ success: true, results: res.data.results });
      setIpAuthError(null);
      if (res.data.summary) {
        const { total, successful, failed } = res.data.summary;
        toast.success(`Delivery report: ${successful}/${total} sent, ${failed} failed`);
      }
      setSmsPage(1);
      await fetchLogs(1, smsLimit);
    } catch (err) {
      const respData = err.response?.data;
      const errorMessage = respData?.error || respData?.reason || respData?.message || err.message || 'Failed to send SMS';
      const ipDetails = respData && (respData.detectedIp || respData.authorizedIps || respData.allowedIps || respData.reason) ? {
        detectedIp: respData.detectedIp,
        authorizedIps: respData.authorizedIps || respData.allowedIps,
        reason: respData.reason || respData.message,
      } : null;
      setIpAuthError(ipDetails);
      setStatus({ success: false, error: errorMessage });
    }
    if (!backgroundJobQueued) setSending(false);
  };

  const handleClearLogs = async () => {
    if (!window.confirm('Clear all SMS logs?')) return;
    try {
      await axios.delete('/sms/logs');
      fetchLogs(smsPage, smsLimit);
    } catch (err) {
      alert('Failed to clear logs');
    }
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

  return (
    <div className="space-y-6 px-0">
      {/* Compose Section */}
      <div className="bg-white p-4 sm:p-6 rounded-lg shadow">
        <h3 className="text-lg sm:text-xl font-bold mb-4 sm:mb-5">Compose SMS</h3>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); handleSend(); }}>
          <div>
            <label className="block text-xs sm:text-sm font-medium mb-2 text-gray-700">Phone Numbers</label>
            <textarea 
              value={numbers} 
              onChange={(e) => {
                markDraftDirty();
                setNumbers(e.target.value);
              }}
              placeholder="Enter phone numbers, comma or newline separated (e.g. +1234567890)" 
              className="border border-gray-300 p-3 w-full min-h-[100px] rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm" 
            />
          </div>
          <div>
            <label className="block text-xs sm:text-sm font-medium mb-2 text-gray-700">Message</label>
            <textarea 
              value={message} 
              onChange={(e) => {
                markDraftDirty();
                setMessage(e.target.value);
              }}
              placeholder="Plain text only" 
              className="border border-gray-300 p-3 w-full min-h-[120px] rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm" 
            />
            <div className="mt-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <p className="text-xs sm:text-sm text-gray-600">
                Use placeholders to personalize SMS text. Supported tokens include <code className="bg-gray-100 px-1 py-0.5 rounded">{`{RECIPIENT_NAME}`}</code> and <code className="bg-gray-100 px-1 py-0.5 rounded">{`{CURRENT_DATE}`}</code>.
              </p>
              <button
                type="button"
                onClick={() => setShowPlaceholderModal(true)}
                className="inline-flex items-center justify-center px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition text-xs sm:text-sm"
              >
                + Insert placeholder
              </button>
            </div>
            <div className="text-xs sm:text-sm text-gray-600 mt-2">
              Characters: <span className="font-semibold">{charCount}</span> • Parts: <span className="font-semibold">{parts}</span>
            </div>
          </div>

          {status && (
            <div className={`p-3 sm:p-4 rounded-lg text-sm ${
              status.success 
                ? 'bg-green-50 border border-green-300 text-green-800' 
                : 'bg-red-50 border border-red-300 text-red-800'
            }`}>
              <p className="font-medium">
                {status.success ? `✓ Sent to ${status.results.length} recipients` : `✕ Error: ${status.error}`}
              </p>
              {status.details && (
                <div className="mt-3 text-xs text-red-800">
                  <div className="font-semibold mb-2">IP Authorization Failed</div>
                  <p>Your request was blocked because your current public IP address is not authorized to send SMS messages.</p>
                  {status.details.detectedIp && (
                    <div className="mt-2">
                      <p className="font-semibold">Detected Public IP</p>
                      <div className="font-mono bg-white p-2 rounded border border-red-200 mt-1">{status.details.detectedIp}</div>
                    </div>
                  )}
                  {status.details.authorizedIps && Array.isArray(status.details.authorizedIps) && status.details.authorizedIps.length > 0 && (
                    <div className="mt-3">
                      <p className="font-semibold">Authorized IP Addresses</p>
                      <ul className="list-disc list-inside mt-1 space-y-1 text-gray-800">
                        {status.details.authorizedIps.map((item, idx) => (
                          <li key={idx} className="font-mono">{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="mt-3">
                    <p className="font-semibold">How to Resolve</p>
                    <p>Your current IP address is not included in the authorized list. Add <span className="font-mono">{status.details.detectedIp}</span> to your authorized IP list or ask your administrator to add it, then try again.</p>
                  </div>
                </div>
              )}
            </div>
          )}
          {placeholderLoadError && (
            <div className="p-3 sm:p-4 rounded-lg bg-yellow-50 border border-yellow-200 text-sm text-yellow-800">
              {placeholderLoadError}
            </div>
          )}
          
          {/* Live sending progress */}
          {queuedTotal > 0 && (
            <div className="p-4 sm:p-5 bg-blue-50 border border-blue-200 rounded-lg space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <h4 className="text-xs sm:text-sm font-semibold text-gray-800">Live SMS Progress</h4>
                <div className="text-xs sm:text-sm text-gray-700 font-medium">{sentCount}/{queuedTotal} sent</div>
              </div>
              <div className="w-full bg-gray-300 h-2 rounded overflow-hidden">
                <div
                  className="bg-green-500 h-2 transition-all duration-300"
                  style={{ width: `${Math.round((sentCount / (queuedTotal || 1)) * 100)}%` }}
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="text-gray-700">
                  <span className="font-medium">Total:</span>
                  <div className="text-lg font-bold text-gray-900">{queuedTotal}</div>
                </div>
                <div className="text-gray-700">
                  <span className="font-medium">Sent:</span>
                  <div className="text-lg font-bold text-green-700">{sentCount}</div>
                </div>
                <div className="text-gray-700">
                  <span className="font-medium">Failed:</span>
                  <div className="text-lg font-bold text-red-700">{failedCount}</div>
                </div>
                <div className="text-gray-700">
                  <span className="font-medium">Remaining:</span>
                  <div className="text-lg font-bold text-gray-900">{remainingCount}</div>
                </div>
              </div>
              {liveActivities.length > 0 && (
                <div className="mt-3 pt-3 border-t border-blue-200">
                  <div className="text-xs font-semibold text-gray-800 mb-2">Recent activity</div>
                  <ul className="space-y-1 max-h-40 overflow-y-auto text-xs">
                    {liveActivities.map((act) => {
                      const isFailure = act.success === false;
                      const isSending = act.status === 'Sending';
                      const statusColor = isFailure ? 'text-red-700' : isSending ? 'text-orange-700' : SENT_SMS_STATUSES.has(act.status) ? 'text-green-700' : 'text-gray-700';
                      
                      return (
                        <li key={act.recipient} className={`${statusColor} font-medium`}>
                          <span>{act.recipient}</span>
                          {act.message && (
                            <span className="text-gray-600 ml-1">
                              — {act.message.length > 40 ? act.message.substring(0, 37) + '...' : act.message}
                            </span>
                          )}
                          <span className="text-gray-500 ml-1">
                            {isSending ? 'sending...' : (isFailure ? `failed: ${act.error || 'error'}` : act.status)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
          
          {deliveryReport && (
            <div className="p-4 sm:p-5 border border-gray-300 rounded-lg bg-gray-50 space-y-3">
              <h4 className="text-base sm:text-lg font-semibold text-gray-900">SMS Sending Completed</h4>
              <div className="grid grid-cols-3 gap-3 text-sm">
                <div>
                  <p className="text-gray-600">Total</p>
                  <p className="text-xl sm:text-2xl font-bold text-gray-900">{deliveryReport.total}</p>
                </div>
                <div>
                  <p className="text-green-700 font-medium">Sent</p>
                  <p className="text-xl sm:text-2xl font-bold text-green-700">{deliveryReport.successful}</p>
                </div>
                <div>
                  <p className="text-red-700 font-medium">Failed</p>
                  <p className="text-xl sm:text-2xl font-bold text-red-700">{deliveryReport.failed}</p>
                </div>
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <button 
              onClick={handleSend} 
              disabled={sending} 
              className="w-full px-4 py-3 bg-black text-white rounded-lg font-medium hover:bg-gray-800 disabled:bg-gray-400 transition text-sm sm:text-base"
            >
              {sending ? 'Sending SMS...' : 'Send SMS'}
            </button>
            <button
              type="button"
              onClick={handleClearComposition}
              className="px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-lg font-medium hover:bg-gray-50 transition text-sm sm:text-base"
            >
              Clear
            </button>
            {sending && (
              <button
                type="button"
                onClick={handleCancelSend}
                className="px-4 py-3 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700 transition text-sm sm:text-base"
              >
                Stop Sending
              </button>
            )}
          {showPlaceholderModal && (
            <SmsPlaceholderInsertModal
              placeholders={smsPlaceholderCategories}
              onClose={() => setShowPlaceholderModal(false)}
              onInsert={handleInsertPlaceholder}
            />
          )}
          </div>
        </form>
      </div>

      {/* Activity Log Section */}
      <div className="bg-white rounded-lg shadow">
        <div className="p-4 sm:p-6 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <h3 className="text-lg sm:text-xl font-bold text-gray-900">SMS Activity Log</h3>
          {logs.length > 0 && (
            <button 
              onClick={handleClearLogs} 
              className="w-full sm:w-auto bg-red-500 hover:bg-red-600 text-white px-4 py-2 rounded-lg text-sm font-medium transition"
            >
              Clear Logs
            </button>
          )}
        </div>

        <div className="p-4 sm:p-6">
          {loadingLogs ? (
            <div className="text-center py-8">
              <div className="w-8 h-8 animate-spin rounded-full border-4 border-gray-300 border-t-blue-500 mx-auto mb-3"></div>
              <p className="text-gray-600 text-sm">Loading logs...</p>
            </div>
          ) : logs.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-gray-500 text-sm">No SMS sent yet.</p>
            </div>
          ) : (
            <>
              {/* Desktop Table View */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-100 border-b border-gray-300">
                    <tr>
                      <th className="px-4 py-3 text-left font-semibold text-gray-900">Recipient</th>
                      <th className="px-4 py-3 text-left font-semibold text-gray-900">Message</th>
                      <th className="px-4 py-3 text-left font-semibold text-gray-900">Status</th>
                      <th className="px-4 py-3 text-left font-semibold text-gray-900">Date</th>
                      <th className="px-4 py-3 text-left font-semibold text-gray-900">Provider ID</th>
                      <th className="px-4 py-3 text-left font-semibold text-gray-900">Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map((log, idx) => (
                      <tr key={idx} className="border-b border-gray-200 hover:bg-gray-50 transition">
                        <td className="px-4 py-3 font-medium text-gray-900">{log.recipient}</td>
                        <td className="px-4 py-3 text-gray-700">{log.message?.substring(0, 40) || '-'}</td>
                        <td className={`px-4 py-3 font-semibold ${log.status === 'Sent' ? 'text-green-600' : 'text-red-600'}`}>
                          {log.status}
                        </td>
                        <td className="px-4 py-3 text-gray-700 text-xs sm:text-sm">
                          {new Date(log.createdAt).toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-gray-700 font-mono text-xs">{log.providerMessageId || '-'}</td>
                        <td className="px-4 py-3 text-red-500 text-xs max-w-xs truncate" title={log.error || ''}>
                          {log.error || '-'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card View */}
              <div className="md:hidden space-y-3">
                {logs.map((log, idx) => (
                  <div key={idx} className="border border-gray-300 rounded-lg p-4 space-y-2 hover:shadow-md transition">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                      <div>
                        <p className="text-xs text-gray-600 font-medium">Recipient</p>
                        <p className="font-semibold text-gray-900 text-sm">{log.recipient}</p>
                      </div>
                      <span className={`text-xs font-semibold px-3 py-1 rounded-full w-fit ${
                        log.status === 'Sent' 
                          ? 'bg-green-100 text-green-800' 
                          : 'bg-red-100 text-red-800'
                      }`}>
                        {log.status}
                      </span>
                    </div>
                    <div>
                      <p className="text-xs text-gray-600 font-medium">Message</p>
                      <p className="text-sm text-gray-700">{log.message?.substring(0, 60) || '-'}</p>
                    </div>
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <p className="text-gray-600 font-medium">Date</p>
                        <p className="text-gray-800">{new Date(log.createdAt).toLocaleDateString()}</p>
                      </div>
                      <div>
                        <p className="text-gray-600 font-medium">Time</p>
                        <p className="text-gray-800">{new Date(log.createdAt).toLocaleTimeString()}</p>
                      </div>
                    </div>
                    {log.providerMessageId && (
                      <div>
                        <p className="text-xs text-gray-600 font-medium">Provider ID</p>
                        <p className="text-xs text-gray-700 font-mono break-all">{log.providerMessageId}</p>
                      </div>
                    )}
                    {log.error && (
                      <div>
                        <p className="text-xs text-red-600 font-medium">Error</p>
                        <p className="text-xs text-red-700">{log.error}</p>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Pagination */}
              <div className="mt-6 flex flex-col gap-4 sm:gap-0 sm:flex-row sm:items-center sm:justify-between border-t border-gray-200 pt-4">
                <div className="text-xs sm:text-sm text-gray-600">
                  Showing <span className="font-semibold">{logs.length}</span> of <span className="font-semibold">{smsPagination.total || 0}</span> entries
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                  <label className="text-gray-700 font-medium">Rows:</label>
                  <select
                    value={smsLimit}
                    onChange={(e) => {
                      setSmsLimit(Number(e.target.value));
                      setSmsPage(1);
                    }}
                    className="border border-gray-300 rounded px-2 py-1 bg-white text-gray-900"
                  >
                    {[10, 25, 50, 100].map((size) => (
                      <option key={size} value={size}>{size}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Pagination Buttons */}
              <div className="mt-4 flex flex-wrap items-center justify-center sm:justify-end gap-2">
                <button
                  onClick={() => setSmsPage(Math.max(1, smsPage - 1))}
                  disabled={smsPage === 1}
                  className="px-3 py-2 rounded bg-gray-200 text-gray-900 text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-300 transition"
                >
                  ← Previous
                </button>
                {buildPageNumbers(smsPage, smsPagination.totalPages || 1).map((page) => (
                  <button
                    key={page}
                    onClick={() => setSmsPage(page)}
                    className={`px-3 py-2 rounded text-xs sm:text-sm font-medium transition ${
                      page === smsPage 
                        ? 'bg-black text-white' 
                        : 'bg-gray-200 text-gray-900 hover:bg-gray-300'
                    }`}
                  >
                    {page}
                  </button>
                ))}
                <button
                  onClick={() => setSmsPage(Math.min(smsPagination.totalPages || 1, smsPage + 1))}
                  disabled={smsPage >= (smsPagination.totalPages || 1)}
                  className="px-3 py-2 rounded bg-gray-200 text-gray-900 text-xs sm:text-sm disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-300 transition"
                >
                  Next →
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
