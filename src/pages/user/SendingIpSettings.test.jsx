// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import { getPublicIP } from '../../utils/ipHelper';
import SendingIpSettings from './SendingIpSettings';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
  },
}));

vi.mock('../../utils/ipHelper', () => ({
  getPublicIP: vi.fn(),
}));

describe('SendingIpSettings', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
    vi.mocked(axios.get).mockResolvedValue({
      data: { ip: '1.1.1.1', status: 'Authorized' },
    });
    vi.mocked(getPublicIP).mockResolvedValue('8.8.8.8');
    vi.mocked(axios.put).mockResolvedValue({
      data: {
        ip: '8.8.8.8',
        status: 'Authorized',
        registeredAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-02-01T00:00:00.000Z',
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('displays the detected public IP and registers it as the replacement IP', async () => {
    render(<SendingIpSettings />);

    expect(await screen.findByText('8.8.8.8')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use detected IP' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change IP' }));

    await waitFor(() => {
      expect(axios.put).toHaveBeenCalledWith(
        '/composition/sending-ip',
        { ip: '8.8.8.8' },
        { headers: { 'x-user-public-ip': '8.8.8.8' } }
      );
    });
    expect(getPublicIP).toHaveBeenCalledWith({ forceRefresh: true });
  });
});
