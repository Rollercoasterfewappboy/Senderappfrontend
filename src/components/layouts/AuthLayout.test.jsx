// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AuthLayout from './AuthLayout';

describe('AuthLayout platform feature cards', () => {
  beforeEach(() => {
    vi.stubGlobal('React', React);
  });

  it('shows the sorter, verifier and linked licensing notice', () => {
    render(
      <MemoryRouter>
        <AuthLayout><div>Sign in</div></AuthLayout>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Email Sorter Pro' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Advanced Email Verifier' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Telegram @Inboxgauranteed' }).getAttribute('href'))
      .toBe('https://t.me/Inboxgauranteed');
    expect(screen.getByText(/latest InboxGuaranteed Windows release and installer/)).toBeTruthy();
  });
});
