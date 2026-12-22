import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const frame = vi.hoisted(() => ({ hosted: false }));

vi.mock('@graphcore/react-kernel', async (importOriginal) => {
  const real = await importOriginal<typeof import('@graphcore/react-kernel')>();
  return {
    ...real,
    useHost: () => ({ ...real.useHost(), hosted: frame.hosted }),
    defineView: (_name: string, Component: any) => Component,
    useAuth: () => ({ isAuthenticated: true, username: 'alice', principalEntityId: 'gc://local/alice', logout: async () => undefined }),
    useEntity: () => null,
    useEntities: () => [],
    useEntityQuery: () => ({ ids: [], hasMore: false, loading: false, refreshing: false }),
    preloadEntityQuery: () => undefined,
    useStrategy: () => ({ run: async () => ({}), busy: false, error: null }),
    useViewState: () => [{ section: 'mine' }, async () => undefined],
  };
});

import { Host } from '@graphcore/react-kernel';
import { HomeView } from '../home/HomeView';
import { PageHeader } from '../shell/PageHeader';

afterEach(() => { cleanup(); frame.hosted = false; });

const hosted = (node: React.ReactNode) => render(<MemoryRouter><Host chrome="none">{node}</Host></MemoryRouter>);
const alone = (node: React.ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);

describe('under a host that draws the chrome', () => {
  it('leaves out the app’s name, badge and account, and keeps New project', () => {
    hosted(<HomeView />);
    expect(screen.queryByRole('heading', { name: 'Tracks' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Account/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /New project/ }).length).toBeGreaterThan(0);
  });

  it('keeps a page’s way up', () => {
    hosted(<PageHeader back={{ to: '/tracks', label: 'All projects' }} title="Roadmap" />);
    expect(screen.getByRole('link', { name: 'All projects' }).getAttribute('href')).toBe('/tracks');
    expect(screen.queryByRole('button', { name: /^Account/ })).toBeNull();
  });

  it('in a frame whose host leaves the chrome to the app, names the app but leaves the account to the host', () => {
    frame.hosted = true;
    render(<MemoryRouter><Host chrome="own"><HomeView /></Host></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Tracks' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Account/ })).toBeNull();
  });

  it('on its own page, names the app and shows the account', () => {
    alone(<HomeView />);
    expect(screen.getByRole('heading', { name: 'Tracks' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Account: alice' })).toBeTruthy();
  });
});
