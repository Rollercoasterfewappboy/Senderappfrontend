// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import SenderLicenseGate from './SenderLicenseGate';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe('SenderLicenseGate', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps sending modules locked until the assigned lifetime key is activated', async () => {
    axios.get.mockResolvedValue({ data: { active: false, license: null } });
    axios.post.mockResolvedValue({
      data: { success: true, license: { status: 'Redeemed', licenseType: 'Lifetime' } },
    });

    render(<SenderLicenseGate><p>Email and SMS tools</p></SenderLicenseGate>);

    expect(await screen.findByText('Sender License Activation')).toBeTruthy();
    expect(screen.queryByText('Email and SMS tools')).toBeNull();
    fireEvent.change(screen.getByLabelText('Enter your one-time Sender License key'), {
      target: { value: 'SENDER-ASSIGNED-KEY' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Activate Sender License' }));

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith('/sender-license/redeem', { key: 'SENDER-ASSIGNED-KEY' });
      expect(screen.getByText('Email and SMS tools')).toBeTruthy();
    });
  });

  it('does not open sending modules if license status cannot be verified', async () => {
    axios.get.mockRejectedValue(new Error('API unavailable'));

    render(<SenderLicenseGate><p>Email and SMS tools</p></SenderLicenseGate>);

    expect(await screen.findByRole('alert')).toHaveTextContent('API unavailable');
    expect(screen.queryByText('Email and SMS tools')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
