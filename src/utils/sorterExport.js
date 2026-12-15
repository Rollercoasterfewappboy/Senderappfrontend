export function getProviderExportFilename(providerName, format, usedNames = new Set()) {
  const base = String(providerName || 'Provider')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '') || 'Provider';
  let uniqueBase = base;
  let suffix = 2;
  while (usedNames.has(uniqueBase.toLowerCase())) {
    uniqueBase = `${base}_${suffix}`;
    suffix += 1;
  }
  usedNames.add(uniqueBase.toLowerCase());
  return `${uniqueBase}.${format}`;
}

export function getSorterExportUrl(baseUrl, jobId, provider, format) {
  const base = String(baseUrl || window.location.origin).replace(/\/api\/?$/, '').replace(/\/+$/, '');
  const url = new URL(`/sorter/jobs/${encodeURIComponent(jobId)}/export`, base);
  url.searchParams.set('provider', provider);
  url.searchParams.set('format', format);
  return url.toString();
}
