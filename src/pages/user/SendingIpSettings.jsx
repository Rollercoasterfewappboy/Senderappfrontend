import { useEffect, useState } from 'react';
import axios from '../../utils/apiClient';
import { getPublicIP } from '../../utils/ipHelper';

export default function SendingIpSettings() {
  const [ip, setIp] = useState('');
  const [detectedIp, setDetectedIp] = useState('');
  const [current, setCurrent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const detectPublicIp = async (forceRefresh = false) => {
    setDetecting(true);
    setError('');
    if (forceRefresh) setDetectedIp('');
    try {
      const publicIp = await getPublicIP({ forceRefresh });
      setDetectedIp(publicIp);
      setIp((value) => value || publicIp);
    } catch (err) {
      setError(err.message || 'Unable to detect your public IP address');
    } finally {
      setDetecting(false);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const res = await axios.get('/composition/sending-ip');
      setCurrent(res.data);
      setIp((value) => value || res.data?.ip || '');
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Unable to load sending IP');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    detectPublicIp(true);
  }, []);

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setMessage('');
    setError('');
    if (!detectedIp || ip.trim().toLowerCase() !== detectedIp.toLowerCase()) {
      setError('Register the detected public IP. Use “Use detected IP” to update the value.');
      setSaving(false);
      return;
    }
    try {
      const res = await axios.put('/composition/sending-ip', { ip }, {
        headers: { 'x-user-public-ip': detectedIp },
      });
      setCurrent(res.data);
      setIp(res.data.ip);
      setMessage(res.data.registeredAt && res.data.updatedAt ? 'Sending IP authorized automatically.' : 'Sending IP authorized.');
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Unable to save sending IP');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-lg shadow p-4 sm:p-6 max-w-2xl">
      <h2 className="text-xl font-bold mb-1">Settings - Sending IP Management</h2>
      <p className="text-sm text-gray-600 mb-6">Register one self-managed sending IP. It is authorized automatically.</p>

      {loading ? (
        <p className="text-sm text-gray-500">Loading...</p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
            <div className="border rounded p-3">
              <p className="text-xs text-gray-500">Detected public IP</p>
              <div className="flex items-center justify-between gap-2">
                <p className="font-mono font-semibold break-all">{detecting ? 'Detecting...' : detectedIp || 'Unavailable'}</p>
                <button
                  type="button"
                  onClick={() => detectPublicIp(true)}
                  disabled={detecting}
                  className="text-sm underline disabled:text-gray-400"
                >
                  Refresh
                </button>
              </div>
            </div>
            <div className="border rounded p-3">
              <p className="text-xs text-gray-500">Current IP</p>
              <p className="font-mono font-semibold">{current?.ip || 'Not registered'}</p>
            </div>
            <div className="border rounded p-3">
              <p className="text-xs text-gray-500">Authorization status</p>
              <p className={current?.ip ? 'text-green-700 font-semibold' : 'text-gray-700 font-semibold'}>{current?.status || 'Not Registered'}</p>
            </div>
            <div className="border rounded p-3">
              <p className="text-xs text-gray-500">Registered</p>
              <p className="text-sm">{current?.registeredAt ? new Date(current.registeredAt).toLocaleString() : '-'}</p>
            </div>
            <div className="border rounded p-3">
              <p className="text-xs text-gray-500">Last updated</p>
              <p className="text-sm">{current?.updatedAt ? new Date(current.updatedAt).toLocaleString() : '-'}</p>
            </div>
          </div>

          <form onSubmit={save} className="flex flex-col sm:flex-row gap-3">
            <input
              value={ip}
              onChange={(event) => setIp(event.target.value)}
              placeholder="Enter IPv4 or IPv6 address"
              aria-label="Sending public IP"
              className="border border-gray-300 rounded-lg px-3 py-2 flex-1 font-mono"
            />
            <button
              type="button"
              onClick={() => detectedIp && setIp(detectedIp)}
              disabled={!detectedIp || detecting}
              className="px-4 py-2 rounded-lg border disabled:text-gray-400"
            >
              Use detected IP
            </button>
            <button
              type="submit"
              disabled={saving || detecting || !detectedIp || !ip.trim()}
              className="px-4 py-2 rounded-lg bg-black text-white disabled:bg-gray-400"
            >
              {current?.ip ? 'Change IP' : 'Register IP'}
            </button>
          </form>
          {message && <p className="mt-3 text-sm text-green-700">{message}</p>}
          {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
        </>
      )}
    </div>
  );
}
