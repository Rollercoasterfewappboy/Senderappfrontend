import { useState, useEffect } from 'react';
import axios from '../../utils/apiClient';
import toast from 'react-hot-toast';
import { useNavigate } from 'react-router-dom';

const DEFAULT_SMTP_CONFIG = {
  name: '',
  enabled: true,
  host: '',
  port: '',
  username: '',
  password: '',
  encryption: 'ssl',
  requireAuth: true,
  multithreadingEnabled: true,
  threadCount: 5,
  maxConcurrentConnections: 5,
  connectionTimeout: 30000,
  autoAdjustThreads: true,
  sendingDelayEnabled: false,
  sendingDelay: 0,
  sendingDelayUnit: 'seconds',
  delayScope: 'global',
  randomizedDelayEnabled: false,
  minimumDelay: 0,
  maximumDelay: 0,
  retryEnabled: true,
  maxRetryAttempts: 3,
};

const RECOMMENDED_ADVANCED_SMTP_CONFIG = {
  multithreadingEnabled: true,
  threadCount: 5,
  maxConcurrentConnections: 5,
  connectionTimeout: 30000,
  autoAdjustThreads: true,
  sendingDelayEnabled: false,
  sendingDelay: 0,
  sendingDelayUnit: 'seconds',
  delayScope: 'global',
  randomizedDelayEnabled: false,
  minimumDelay: 0,
  maximumDelay: 0,
  retryEnabled: true,
  maxRetryAttempts: 3,
};

export default function EmailSettings({ onSave, onCancel, initialSettings }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    provider: 'smtp',
    smtp: [],
    aws: { username: '', password: '', region: '' },
    resend: { apiKey: '' },
    fromEmail: '',
    subjectMode: 'Manual',
    fromNameSelectionMode: 'Manual',
  });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  // Sync form with initialSettings
  useEffect(() => {
    if (initialSettings) {
      setForm(prev => ({
        ...prev,
        ...initialSettings,
        fromNameSelectionMode: initialSettings.fromNameSelectionMode || initialSettings.fromEmailSelectionMode || prev.fromNameSelectionMode || 'Manual',
      }));
    }
  }, [initialSettings]);

  const handleProviderChange = (e) => {
    setForm(prev => ({ ...prev, provider: e.target.value }));
  };

  const handleSmtpChange = (index, field, value) => {
    setForm(prev => {
      const newSmtp = [...prev.smtp];
      newSmtp[index] = { ...newSmtp[index], [field]: value };
      return { ...prev, smtp: newSmtp };
    });
  };

  const resetAdvancedSmtpConfig = (index) => {
    setForm((prev) => ({
      ...prev,
      smtp: prev.smtp.map((config, configIndex) => configIndex === index
        ? { ...config, ...RECOMMENDED_ADVANCED_SMTP_CONFIG }
        : config),
    }));
  };

  const addSmtpConfig = () => {
    setForm(prev => ({
      ...prev,
      smtp: [...prev.smtp, { ...DEFAULT_SMTP_CONFIG, name: `SMTP ${prev.smtp.length + 1}` }]
    }));
  };

  const removeSmtpConfig = (index) => {
    if (window.confirm('Remove this SMTP configuration?')) {
      setForm(prev => ({
        ...prev,
        smtp: prev.smtp.filter((_, i) => i !== index)
      }));
    }
  };

  const handleAwsChange = (field, value) => {
    setForm(prev => ({
      ...prev,
      aws: { ...prev.aws, [field]: value }
    }));
  };

  const handleResendChange = (field, value) => {
    setForm(prev => ({
      ...prev,
      resend: { ...prev.resend, [field]: value }
    }));
  };

  const handleSubjectModeChange = (value) => {
    setForm(prev => ({ ...prev, subjectMode: value }));
  };

  const handleFromEmailChange = (value) => {
    setForm(prev => ({ ...prev, fromEmail: value }));
  };

  const handleFromNameSelectionModeChange = (value) => {
    setForm(prev => ({ ...prev, fromNameSelectionMode: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      await onSave(form);
      setSuccess('Settings saved!');
    } catch (err) {
      const msg = err?.message || 'Failed to save settings.';
      setError(msg);
      toast.error(msg);
    }
    setSaving(false);
  };

  const handleTestConnection = async () => {
    setError(null);
    setSuccess(null);
    setTesting(true);
    try {
      const res = await axios.post('/email/settings/test', form, { timeout: 20000 });
      if (res.data && res.data.success) {
        setSuccess(res.data.message || 'Connected Successfully.');
      } else {
        setError(res.data?.message ? `Connection Failed: ${res.data.message}` : 'Connection Failed.');
      }
    } catch (err) {
      const msg = err?.response?.data?.message || err.message || 'Connection test failed';
      setError(`Connection Failed: ${msg}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="bg-white p-6 rounded shadow max-w-4xl">
      <h2 className="text-xl font-bold mb-4">Email Settings</h2>
      <div className="mb-4 p-3 rounded border border-yellow-300 bg-yellow-50 text-sm text-yellow-800">
        Note: Sender access is restricted by authorized IP address. Your current IP must be approved by the global admin before sending emails.
      </div>
      <form onSubmit={handleSubmit} className="space-y-6">
        <div>
          <label className="block font-semibold mb-1">Provider</label>
          <select
            value={form.provider}
            onChange={handleProviderChange}
            className="border p-2 w-full"
          >
            <option value="smtp">SMTP (Multiple configs with rotation)</option>
            <option value="aws">AWS SMTP</option>
            <option value="resend">Resend API</option>
          </select>
        </div>

        {form.provider === 'smtp' && (
          <div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold">SMTP Configurations</h3>
              <button type="button" onClick={addSmtpConfig} className="bg-blue-500 text-white px-3 py-1 rounded text-sm">
                Add SMTP
              </button>
            </div>
            {form.smtp.length === 0 ? (
              <p className="text-gray-500">No SMTP configurations. Click "Add SMTP" to get started.</p>
            ) : (
              form.smtp.map((smtp, index) => (
                <div key={index} className="border rounded p-4 mb-4 bg-gray-50">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="font-semibold">{smtp.name || `SMTP ${index + 1}`}</h4>
                    <div className="flex items-center gap-2">
                      <label className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={smtp.enabled}
                          onChange={(e) => handleSmtpChange(index, 'enabled', e.target.checked)}
                        />
                        Enabled
                      </label>
                      <button type="button" onClick={() => removeSmtpConfig(index)} className="text-red-500 text-sm">
                        Remove
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      type="text"
                      placeholder="Name"
                      value={smtp.name}
                      onChange={(e) => handleSmtpChange(index, 'name', e.target.value)}
                      className="border p-2"
                      required
                    />
                    <input
                      type="text"
                      placeholder="Host"
                      value={smtp.host}
                      onChange={(e) => handleSmtpChange(index, 'host', e.target.value)}
                      className="border p-2"
                      required
                    />
                    <input
                      type="number"
                      placeholder="Port"
                      value={smtp.port}
                      onChange={(e) => handleSmtpChange(index, 'port', e.target.value)}
                      className="border p-2"
                      required
                    />
                    <select
                      value={smtp.encryption}
                      onChange={(e) => handleSmtpChange(index, 'encryption', e.target.value)}
                      className="border p-2"
                    >
                      <option value="ssl">SSL</option>
                      <option value="tls">TLS</option>
                      <option value="none">None</option>
                    </select>
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        id={`requireAuth-${index}`}
                        checked={smtp.requireAuth}
                        onChange={(e) => handleSmtpChange(index, 'requireAuth', e.target.checked)}
                      />
                      <label htmlFor={`requireAuth-${index}`} className="text-sm">Require Auth</label>
                    </div>
                    {smtp.requireAuth && (
                      <>
                        <input
                          type="text"
                          placeholder="Username"
                          value={smtp.username}
                          onChange={(e) => handleSmtpChange(index, 'username', e.target.value)}
                          className="border p-2"
                          required
                        />
                        <input
                          type="password"
                          placeholder="Password"
                          value={smtp.password}
                          onChange={(e) => handleSmtpChange(index, 'password', e.target.value)}
                          className="border p-2"
                          required
                        />
                      </>
                    )}
                  </div>
                  <div className="mt-4 space-y-3">
                    <details className="rounded border bg-white p-3">
                      <summary className="cursor-pointer font-semibold">Multithreading Configuration</summary>
                      <p className="mt-2 text-xs text-gray-600">Bounded worker concurrency for this SMTP entry. Ordered SMTP failover remains unchanged.</p>
                      <div className="mt-3 grid grid-cols-2 gap-3">
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={smtp.multithreadingEnabled ?? false} onChange={(e) => handleSmtpChange(index, 'multithreadingEnabled', e.target.checked)} />
                          Enable multithreaded sending
                        </label>
                        <label className="text-sm">Sending threads (1-30)
                          <input type="number" min="1" max="30" step="1" value={smtp.threadCount ?? 5} onChange={(e) => handleSmtpChange(index, 'threadCount', Number(e.target.value))} className="mt-1 w-full border p-2" />
                        </label>
                        <label className="text-sm">Max concurrent SMTP connections (1-30)
                          <input type="number" min="1" max="30" step="1" value={smtp.maxConcurrentConnections ?? 5} onChange={(e) => handleSmtpChange(index, 'maxConcurrentConnections', Number(e.target.value))} className="mt-1 w-full border p-2" />
                        </label>
                        <label className="text-sm">Connection timeout (milliseconds)
                          <input type="number" min="1000" max="120000" step="1000" value={smtp.connectionTimeout ?? 30000} onChange={(e) => handleSmtpChange(index, 'connectionTimeout', Number(e.target.value))} className="mt-1 w-full border p-2" />
                        </label>
                      </div>
                    </details>

                    <details className="rounded border bg-white p-3">
                      <summary className="cursor-pointer font-semibold">Sending Delay Configuration</summary>
                      <p className="mt-2 text-xs text-gray-600">Delay is off by default. A global delay spaces submissions across all worker threads; enable pacing only when required by your provider&apos;s sending limits. Randomization does not override provider limits.</p>
                      <div className="mt-3 grid grid-cols-2 gap-3">
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={smtp.sendingDelayEnabled ?? false} onChange={(e) => handleSmtpChange(index, 'sendingDelayEnabled', e.target.checked)} />
                          Enable sending delay
                        </label>
                        <label className="text-sm">Delay unit
                          <select value={smtp.sendingDelayUnit || 'seconds'} onChange={(e) => handleSmtpChange(index, 'sendingDelayUnit', e.target.value)} className="mt-1 w-full border p-2">
                            <option value="seconds">Seconds</option>
                            <option value="milliseconds">Milliseconds</option>
                          </select>
                        </label>
                        <label className="text-sm">Delay between emails
                          <input type="number" min="0" step="any" value={smtp.sendingDelay ?? 0} onChange={(e) => handleSmtpChange(index, 'sendingDelay', Number(e.target.value))} className="mt-1 w-full border p-2" />
                        </label>
                        <label className="text-sm">Delay scope
                          <select value={smtp.delayScope || 'global'} onChange={(e) => handleSmtpChange(index, 'delayScope', e.target.value)} className="mt-1 w-full border p-2">
                            <option value="global">Global (shared by workers)</option>
                            <option value="per-thread">Per thread</option>
                          </select>
                        </label>
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={smtp.randomizedDelayEnabled ?? false} onChange={(e) => handleSmtpChange(index, 'randomizedDelayEnabled', e.target.checked)} />
                          Randomized delay range
                        </label>
                        {smtp.randomizedDelayEnabled && (
                          <>
                            <label className="text-sm">Minimum delay
                              <input type="number" min="0" step="any" value={smtp.minimumDelay ?? 5} onChange={(e) => handleSmtpChange(index, 'minimumDelay', Number(e.target.value))} className="mt-1 w-full border p-2" />
                            </label>
                            <label className="text-sm">Maximum delay
                              <input type="number" min="0" step="any" value={smtp.maximumDelay ?? 15} onChange={(e) => handleSmtpChange(index, 'maximumDelay', Number(e.target.value))} className="mt-1 w-full border p-2" />
                            </label>
                          </>
                        )}
                      </div>
                    </details>

                    <details className="rounded border bg-white p-3">
                      <summary className="cursor-pointer font-semibold">Intelligent Sending Rate</summary>
                      <label className="mt-3 flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={smtp.autoAdjustThreads ?? false} onChange={(e) => handleSmtpChange(index, 'autoAdjustThreads', e.target.checked)} />
                        Automatically reduce concurrency after transient failures and recover cautiously after stable sends
                      </label>
                    </details>

                    <details className="rounded border bg-white p-3">
                      <summary className="cursor-pointer font-semibold">Retry Management</summary>
                      <div className="mt-3 grid grid-cols-2 gap-3">
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={smtp.retryEnabled ?? false} onChange={(e) => handleSmtpChange(index, 'retryEnabled', e.target.checked)} />
                          Retry temporary failures
                        </label>
                        <label className="text-sm">Maximum retry attempts (0-10)
                          <input type="number" min="0" max="10" step="1" value={smtp.maxRetryAttempts ?? 3} onChange={(e) => handleSmtpChange(index, 'maxRetryAttempts', Number(e.target.value))} className="mt-1 w-full border p-2" />
                        </label>
                      </div>
                    </details>
                    <button type="button" onClick={() => resetAdvancedSmtpConfig(index)} className="border px-3 py-1 text-sm rounded">
                      Restore recommended defaults
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {form.provider === 'aws' && (
          <div className="space-y-3">
            <input
              type="text"
              placeholder="AWS Access Key ID"
              value={form.aws.username}
              onChange={(e) => handleAwsChange('username', e.target.value)}
              className="border p-2 w-full"
              required
            />
            <input
              type="password"
              placeholder="AWS Secret Access Key"
              value={form.aws.password}
              onChange={(e) => handleAwsChange('password', e.target.value)}
              className="border p-2 w-full"
              required
            />
            <input
              type="text"
              placeholder="AWS Region"
              value={form.aws.region}
              onChange={(e) => handleAwsChange('region', e.target.value)}
              className="border p-2 w-full"
              required
            />
          </div>
        )}

        {form.provider === 'resend' && (
          <input
            type="text"
            placeholder="Resend API Key"
            value={form.resend.apiKey}
            onChange={(e) => handleResendChange('apiKey', e.target.value)}
            className="border p-2 w-full"
            required
          />
        )}

        <div className="mb-4">
          <label className="block text-sm font-semibold mb-1">Subject Generation Mode</label>
          <select
            value={form.subjectMode}
            onChange={(e) => handleSubjectModeChange(e.target.value)}
            className="border p-2 w-full"
          >
            <option value="Manual">Manual (require typed subject)</option>
            <option value="Preview">Preview (suggest subject before send)</option>
            <option value="Hidden">Hidden Auto-Generate Subject</option>
          </select>
          <p className="text-xs text-gray-500 mt-1">Choose whether the system should generate a subject when you leave it blank.</p>
        </div>

        <div className="mb-4">
          <label className="block text-sm font-semibold mb-1">From Name Selection Mode</label>
          <select
            value={form.fromNameSelectionMode || 'Manual'}
            onChange={(e) => handleFromNameSelectionModeChange(e.target.value)}
            className="border p-2 w-full"
          >
            <option value="Manual">Manual</option>
            <option value="Preview">Preview Auto-Select</option>
            <option value="Hidden">Hidden Auto-Generate From Name</option>
          </select>
          <p className="text-xs text-gray-500 mt-1">Manual keeps the typed from name. Preview auto-selects a body-based from name. Hidden auto-generates one when none is supplied.</p>
        </div>

        <input
          type="email"
          placeholder="From Email"
          value={form.fromEmail}
          onChange={(e) => handleFromEmailChange(e.target.value)}
          className="border p-2 w-full"
          required
        />

        {error && <div className="text-red-600">{error}</div>}
        {success && <div className="text-green-600">{success}</div>}

        <div className="flex gap-3">
          <button type="button" onClick={() => navigate('/user/email-compose')} className="bg-gray-500 text-white px-4 py-2 rounded">
            Back to Compose
          </button>
          <button type="submit" disabled={saving} className="bg-black text-white px-4 py-2 rounded">
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
          <button type="button" onClick={handleTestConnection} disabled={testing} className="border px-4 py-2 rounded">
            {testing ? 'Testing...' : 'Test Connection'}
          </button>
          <button type="button" onClick={onCancel} className="border px-4 py-2 rounded">
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
