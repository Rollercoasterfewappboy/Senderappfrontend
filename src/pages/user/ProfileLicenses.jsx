import { useCallback, useEffect, useState } from 'react';
import axios from '../../utils/apiClient';
import { refreshApplicationLicenseStatus, setApplicationLicenseStatus } from '../../utils/licenseState';

const FEATURE_LABELS = [
  ['sender', 'Email Sender and SMS Sender'],
  ['sorter', 'Email Sorter Pro'],
  ['verifier', 'Advanced Email Verifier'],
];

export default function ProfileLicenses() {
  const [status, setStatus] = useState(null);
  const [key, setKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadStatus = useCallback(async () => {
    const licenseStatus = await refreshApplicationLicenseStatus();
    setStatus(licenseStatus);
    return licenseStatus;
  }, []);

  useEffect(() => {
    loadStatus()
      .catch((requestError) => setError(requestError.response?.data?.error || requestError.message || 'Unable to load license status.'))
      .finally(() => setLoading(false));
  }, [loadStatus]);

  const activate = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await axios.post('/global-license/redeem', { key: key.trim() });
      setKey('');
      setNotice(response.data.message || 'Global Application License activated.');
      if (response.data.globalActive !== undefined) {
        setApplicationLicenseStatus(response.data);
        setStatus(response.data);
      } else {
        await loadStatus();
      }
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to activate Global Application License.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900">Profile and Licenses</h1>
        <p className="mt-1 text-sm text-gray-600">View your feature access or activate a Global Application License assigned to your account.</p>
      </header>

      <section className="rounded-lg border bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold">Global Application License</h2>
        {loading ? (
          <p className="mt-3 text-sm text-gray-600">Loading license status…</p>
        ) : (
          <>
            <div className={`mt-3 rounded-md p-3 text-sm ${status?.globalActive ? 'bg-green-50 text-green-800' : 'bg-gray-50 text-gray-700'}`}>
              {status?.globalActive
                ? `Active${status.globalLicense?.maskedKey ? ` · ${status.globalLicense.maskedKey}` : ''}. All licensed features are unlocked.`
                : status?.globalLicense
                  ? `Global License status: ${status.globalLicense.status}. It is not currently unlocking features.`
                  : 'No Global Application License is active for this account.'}
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {FEATURE_LABELS.map(([feature, label]) => (
                <p key={feature} className="rounded border px-3 py-2 text-sm">
                  <span className={status?.features?.[feature]?.active ? 'font-medium text-green-700' : 'text-gray-600'}>
                    {status?.features?.[feature]?.active ? 'Active' : 'Not licensed'}
                  </span>
                  <span className="ml-2">{label}</span>
                  {status?.features?.[feature]?.source === 'individual' && <span className="ml-1 text-xs text-gray-500">(individual license)</span>}
                </p>
              ))}
            </div>
          </>
        )}

        {!status?.globalActive && (
          <form onSubmit={activate} className="mt-5 space-y-3">
            <label htmlFor="global-license-key" className="block text-sm font-medium text-gray-800">Global License Activation Key</label>
            <input
              id="global-license-key"
              autoComplete="off"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="Enter your assigned Global License key"
              className="w-full rounded border px-3 py-2 font-mono"
            />
            <button disabled={busy || loading || !key.trim()} className="rounded bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
              {busy ? 'Activating…' : 'Activate Global License'}
            </button>
          </form>
        )}
      </section>

      <section className="rounded-lg border border-blue-200 bg-blue-50 p-5">
        <h2 className="font-semibold text-blue-900">Independent Feature Licenses</h2>
        <p className="mt-1 text-sm text-blue-800">Email Sorter Pro, Advanced Email Verifier, and the Sender module can each use their own lifetime license. Contact the Global Admin to request an individual feature key or one Global Application License for all features.</p>
      </section>

      {notice && <p role="status" className="text-sm text-green-700">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </section>
  );
}
