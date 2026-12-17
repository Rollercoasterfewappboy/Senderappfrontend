// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from '../../utils/apiClient';
import ProfileLicenses from './ProfileLicenses';

vi.mock('../../utils/apiClient', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe('ProfileLicenses', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
    vi.clearAllMocks();
    axios.get.mockResolvedValue({
      data: {
        globalActive: false,
        globalLicense: null,
        allFeatureAccessActive: false,
        features: {
          sender: { active: false, source: null },
          sorter: { active: false, source: null },
          verifier: { active: false, source: null },
        },
      },
    });
  });

  it('submits the Global License key and reports successful activation', async () => {
    axios.post.mockResolvedValue({
      data: {
        message: 'Global Application License activated.',
        globalActive: true,
        globalLicense: { status: 'Redeemed' },
        features: {
          sender: { active: true, source: 'global' },
          sorter: { active: true, source: 'global' },
          verifier: { active: true, source: 'global' },
        },
        allFeatureAccessActive: true,
      },
    });
    render(<ProfileLicenses />);

    fireEvent.change(await screen.findByLabelText('Global License Activation Key'), {
      target: { value: 'IGLOBAL-ASSIGNED-KEY' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Activate Global License' }));

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledWith('/global-license/redeem', { key: 'IGLOBAL-ASSIGNED-KEY' });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Global Application License activated.');
    expect(screen.queryByLabelText('Global License Activation Key')).toBeNull();
  });

  it('shows the backend assignment-mismatch response', async () => {
    axios.post.mockRejectedValue({
      response: { data: { error: 'This Global License key is assigned to another user account.' } },
    });
    render(<ProfileLicenses />);

    fireEvent.change(await screen.findByLabelText('Global License Activation Key'), {
      target: { value: 'IGLOBAL-OTHER-USER-KEY' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Activate Global License' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('assigned to another user');
  });
});
