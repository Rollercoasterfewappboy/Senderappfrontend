import { useCallback, useEffect, useState } from 'react';
import axios from '../../utils/apiClient';

export default function SorterLicenseManagement() {
  const [product, setProduct] = useState('EMAIL_SORTER_PRO_MAX');
  const [assignedTo, setAssignedTo] = useState('');
  const [licenses, setLicenses] = useState([]);
  const [users, setUsers] = useState([]);
  const [assignmentDrafts, setAssignmentDrafts] = useState({});
  const [generatedKey, setGeneratedKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ page: 1, limit: 100, total: 0, totalPages: 1 });

  const load = useCallback(async () => {
    const params = { q: search.trim(), page, limit: 100 };
    const [licenseResponse, userResponse] = await Promise.all([
      axios.get('/api/global-admin/sorter-licenses', { params }),
      axios.get('/api/global-admin/users'),
    ]);
    setLicenses(licenseResponse.data.licenses || []);
    setPagination(licenseResponse.data.pagination || { page: 1, limit: 100, total: (licenseResponse.data.licenses || []).length, totalPages: 1 });
    setUsers((userResponse.data.users || []).filter((user) => user.isActive));
  }, [page, search]);

  useEffect(() => {
    load().catch((requestError) => setError(requestError.response?.data?.message || requestError.message || 'Unable to load sorter licenses.'));
  }, [load]);

  const generate = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    setGeneratedKey('');
    try {
      const response = await axios.post('/api/global-admin/sorter-licenses', {
        product,
        assignedTo,
      });
      setGeneratedKey(response.data.key);
      setNotice('Copy this key now. The full value is only shown at generation.');
      setAssignedTo('');
      await load();
    } catch (requestError) {
      setError(requestError.response?.data?.message || requestError.message || 'Unable to generate key.');
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (license, action) => {
    setError('');
    setNotice('');
    try {
      if (action === 'delete') {
        if (!window.confirm('Soft-delete and revoke this product license?')) return;
        await axios.delete(`/api/global-admin/sorter-licenses/${license._id}`);
      } else if (action === 'regenerate') {
        if (!window.confirm('Regenerate this product license key? The previous key will stop working.')) return;
        const response = await axios.put(`/api/global-admin/sorter-licenses/${license._id}/regenerate`);
        setGeneratedKey(response.data.key);
        setNotice('Product License regenerated. Copy the replacement key now.');
      } else if (action === 'assign') {
        const selectedUser = assignmentDrafts[license._id] || license.assignedTo?._id;
        if (!selectedUser) {
          setError('Select a registered user before assigning this license.');
          return;
        }
        await axios.put(`/api/global-admin/sorter-licenses/${license._id}/assign`, { assignedTo: selectedUser });
      } else {
        await axios.put(`/api/global-admin/sorter-licenses/${license._id}/${action}`);
      }
      await load();
      if (action !== 'regenerate') setNotice(action === 'assign' ? 'License assigned successfully.' : `License ${action} completed.`);
    } catch (requestError) {
      setError(requestError.response?.data?.message || requestError.message || `Unable to ${action} key.`);
    }
  };

  const copyKey = async () => {
    try {
      await navigator.clipboard.writeText(generatedKey);
      setNotice('License key copied to clipboard.');
    } catch (copyError) {
      setError(copyError.message || 'Unable to copy key. Select and copy the displayed value.');
    }
  };

  return (
    <section className="space-y-5">
      <header>
        <h2 className="text-xl font-bold">Product License Management</h2>
        <p className="text-sm text-gray-600">Generate and manage one-time, user-assigned lifetime keys. The full key is shown only once.</p>
      </header>
      <div className="relative">
        <svg className="pointer-events-none absolute left-5 top-1/2 h-6 w-6 -translate-y-1/2 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
        </svg>
        <input
          aria-label="Product license search"
          value={search}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }}
          placeholder="Search licenses, users, products or status..."
          className="w-full rounded-3xl border border-slate-300 bg-slate-50 py-4 pl-14 pr-5 text-lg shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
        />
      </div>
      <form onSubmit={generate} className="flex flex-wrap items-end gap-3 rounded-lg border bg-white p-4">
        <label className="flex flex-col gap-1 text-sm">Product
          <select value={product} onChange={(event) => setProduct(event.target.value)} className="rounded border px-3 py-2">
            <option value="EMAIL_SORTER_PRO_MAX">Email Sorter Pro</option>
            <option value="ADVANCED_EMAIL_VERIFIER">Advanced Email Verifier</option>
            <option value="SENDER_LICENSE">Sender License (Email + SMS)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">Assign to registered user
          <select required value={assignedTo} onChange={(event) => setAssignedTo(event.target.value)} className="min-w-64 rounded border px-3 py-2">
            <option value="">Select a user</option>
            {users.map((user) => (
              <option key={user._id} value={user._id}>
                {[user.firstName, user.lastName].filter(Boolean).join(' ')} ({user.email})
              </option>
            ))}
          </select>
        </label>
        <button disabled={busy || !assignedTo} className="rounded bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? 'Generating…' : 'Generate Lifetime License'}</button>
      </form>
      {!users.length && <p className="text-sm text-amber-700">Create or activate a registered user before generating a license.</p>}
      {generatedKey && <div className="flex flex-wrap items-center gap-3 rounded border border-amber-300 bg-amber-50 p-4"><code className="break-all font-mono">{generatedKey}</code><button onClick={copyKey} className="rounded border px-3 py-1.5">Copy key</button></div>}
      {notice && <p role="status" className="text-sm text-green-700">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="overflow-auto rounded-lg border bg-white">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-gray-50"><tr>{['Key ID', 'Masked key', 'Product', 'Status', 'Generated', 'Generated by', 'Expiry', 'Redemption', 'Assigned to', 'Redeemed by', 'Actions'].map((header) => <th key={header} className="p-3">{header}</th>)}</tr></thead>
          <tbody>{licenses.map((license) => (
            <tr key={license._id} className="border-t">
              <td className="p-3 font-mono">{license.keyId}</td><td className="p-3 font-mono">{license.maskedKey}</td>
              <td className="p-3">{license.product}</td><td className="p-3">{license.status}</td>
              <td className="p-3">{new Date(license.createdAt).toLocaleString()}</td><td className="p-3">{license.createdBy}</td>
              <td className="p-3">{license.expiresAt ? new Date(license.expiresAt).toLocaleDateString() : 'Lifetime'}</td>
              <td className="p-3">{license.redemptionStatus}{license.redeemedAt ? ` · ${new Date(license.redeemedAt).toLocaleDateString()}` : ''}</td>
              <td className="p-3">
                {['Generated', 'Active', 'Disabled'].includes(license.status) && license.redemptionStatus === 'Unredeemed' ? (
                  <div className="flex min-w-64 gap-2">
                    <select
                      aria-label={`Assign license ${license.keyId}`}
                      value={assignmentDrafts[license._id] ?? license.assignedTo?._id ?? ''}
                      onChange={(event) => setAssignmentDrafts((current) => ({ ...current, [license._id]: event.target.value }))}
                      className="min-w-0 rounded border px-2 py-1"
                    >
                      <option value="">Select a user</option>
                      {users.map((user) => <option key={user._id} value={user._id}>{user.email}</option>)}
                    </select>
                    <button onClick={() => runAction(license, 'assign')} className="text-blue-700">Assign</button>
                  </div>
                ) : license.assignedTo?.email || '—'}
              </td>
              <td className="p-3">{license.redeemedBy?.email || '—'}</td>
              <td className="p-3"><div className="flex flex-wrap gap-2">
                {['Generated', 'Disabled'].includes(license.status) && license.redemptionStatus === 'Unredeemed' && <button onClick={() => runAction(license, 'activate')} className="text-blue-700">Activate</button>}
                {license.status !== 'Disabled' && !['Deleted', 'Revoked', 'Expired'].includes(license.status) && <button onClick={() => runAction(license, 'disable')} className="text-amber-700">Disable</button>}
                {license.status === 'Disabled' && <button onClick={() => runAction(license, 'reactivate')} className="text-green-700">Enable</button>}
                {!['Deleted', 'Revoked', 'Expired'].includes(license.status) && <button onClick={() => runAction(license, 'revoke')} className="text-orange-700">Revoke</button>}
                {!['Deleted', 'Revoked', 'Expired'].includes(license.status) && <button onClick={() => runAction(license, 'regenerate')} className="text-blue-700">Regenerate</button>}
                {license.status !== 'Deleted' && <button onClick={() => runAction(license, 'delete')} className="text-red-700">Delete</button>}
              </div></td>
            </tr>
          ))}</tbody>
        </table>
        {!licenses.length && <p className="p-8 text-center text-gray-500">No product license keys generated.</p>}
      </div>
      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-end gap-3 text-sm">
          <button type="button" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))} className="rounded border px-3 py-1 disabled:opacity-50">Previous</button>
          <span>Page {pagination.page} of {pagination.totalPages}</span>
          <button type="button" disabled={page >= pagination.totalPages} onClick={() => setPage((current) => current + 1)} className="rounded border px-3 py-1 disabled:opacity-50">Next</button>
        </div>
      )}
    </section>
  );
}
