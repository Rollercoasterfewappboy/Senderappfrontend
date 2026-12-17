import { useCallback, useEffect, useState } from 'react';
import axios from '../../utils/apiClient';
import { refreshApplicationLicenseStatus, subscribeApplicationLicenseStatus } from '../../utils/licenseState';

// eslint-disable-next-line react/prop-types
export default function SenderLicenseGate({ children }) {
  const [license, setLicense] = useState(null);
  const [active, setActive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');

  const loadLicense = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await axios.get('/sender-license');
      setLicense(response.data.license || null);
      setActive(Boolean(response.data.active));
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to load Sender License status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLicense();
  }, [loadLicense]);

  useEffect(() => subscribeApplicationLicenseStatus((status) => {
    if (status?.globalActive || status?.features?.sender?.active) {
      setActive(true);
      setLicense(status.globalActive
        ? { licenseType: 'Global Application', status: 'Redeemed', product: 'GLOBAL_APPLICATION_LICENSE' }
        : status.features.sender.license || { licenseType: 'Lifetime', status: 'Redeemed' });
      setLoading(false);
      setError('');
    } else if (status) {
      setActive(false);
      setLoading(false);
    }
  }), []);

  const activate = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await axios.post('/sender-license/redeem', { key: key.trim() });
      setLicense(response.data.license || null);
      setActive(true);
      setKey('');
      await refreshApplicationLicenseStatus();
    } catch (requestError) {
      setError(requestError.response?.data?.error || requestError.message || 'Unable to activate Sender License.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <p role="status" className="rounded border bg-white p-5 text-gray-700">Checking Sender License…</p>;
  }

  if (error && !license && !active) {
    return (
      <section className="mx-auto max-w-xl rounded-lg border bg-white p-6">
        <h2 className="text-xl font-bold">Sender License status unavailable</h2>
        <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>
        <button type="button" onClick={loadLicense} className="mt-4 rounded border px-4 py-2">Retry</button>
      </section>
    );
  }

  if (!active) {
    return (
      <section className="mx-auto max-w-xl rounded-lg border bg-white p-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-700">Email Sender + SMS Sender</p>
        <h2 className="mt-2 text-2xl font-bold">Sender License Activation</h2>
        <p className="mt-3 text-sm text-gray-600">
          A Sender License is required to use both sending modules. It is assigned by the Global Admin to one registered account.
        </p>
        <p className="mt-2 text-sm text-gray-600">Contact the Global Admin if you need a key issued or assigned to your account.</p>
        {license && <p className="mt-3 text-sm text-gray-600">Previous Sender License status: {license.status}</p>}
        <form onSubmit={activate} className="mt-5 space-y-3">
          <label htmlFor="sender-license-key" className="block text-sm font-medium">Enter your one-time Sender License key</label>
          <input
            id="sender-license-key"
            autoComplete="off"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            className="w-full rounded border px-3 py-2 font-mono"
          />
          <button disabled={busy || !key.trim()} className="rounded bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
            {busy ? 'Validating…' : 'Activate Sender License'}
          </button>
        </form>
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      </section>
    );
  }

  return (
    <>
      <p className="mb-4 text-sm text-green-700">Sender License active · {license?.licenseType || 'Lifetime'}</p>
      {children}
    </>
  );
}
