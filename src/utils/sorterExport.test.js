import { describe, expect, it } from 'vitest';
import { getProviderExportFilename, getSorterExportUrl } from './sorterExport';

describe('sorter provider exports', () => {
  it('creates safe, distinct provider filenames', () => {
    const used = new Set();
    expect(getProviderExportFilename('Yahoo Business', 'csv', used)).toBe('Yahoo_Business.csv');
    expect(getProviderExportFilename('Yahoo-Business', 'csv', used)).toBe('Yahoo_Business_2.csv');
  });

  it('preserves API paths when building a URL from an /api base', () => {
    expect(getSorterExportUrl('https://api.example.test/api/', 'job-id', 'Google Workspace', 'txt'))
      .toBe('https://api.example.test/sorter/jobs/job-id/export?provider=Google+Workspace&format=txt');
  });
});
