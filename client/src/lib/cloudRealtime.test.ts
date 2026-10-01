import { beforeEach, describe, expect, it, vi } from 'vitest';

const realtimeMocks = vi.hoisted(() => {
  const callbacks: Array<() => void> = [];
  const channel = {
    on: vi.fn((_event: string, _filter: unknown, callback: () => void) => {
      callbacks.push(callback);
      return channel;
    }),
    subscribe: vi.fn((callback?: (status: string) => void) => {
      callback?.('SUBSCRIBED');
      return Promise.resolve('SUBSCRIBED');
    })
  };
  return {
    callbacks,
    channel,
    client: {
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(() => Promise.resolve('ok'))
    }
  };
});

vi.mock('./supabaseClient', () => ({
  getSupabaseClient: () => realtimeMocks.client
}));

import { subscribeToCloudDatabaseChanges } from './cloudDatabase';

describe('Supabase Realtime subscription', () => {
  beforeEach(() => {
    realtimeMocks.callbacks.length = 0;
    realtimeMocks.channel.on.mockClear();
    realtimeMocks.channel.subscribe.mockClear();
    realtimeMocks.client.channel.mockClear();
    realtimeMocks.client.removeChannel.mockClear();
  });

  it('debounces alterações de várias tabelas em uma única recarga', async () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeToCloudDatabaseChanges(onChange, ['weekly_demands', 'weekly_demand_items'], 0);

    expect(realtimeMocks.client.channel).toHaveBeenCalledTimes(1);
    expect(realtimeMocks.channel.on).toHaveBeenCalledTimes(2);
    expect(realtimeMocks.channel.subscribe).toHaveBeenCalledTimes(1);

    realtimeMocks.callbacks.forEach((callback) => callback());
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(realtimeMocks.client.removeChannel).toHaveBeenCalledWith(realtimeMocks.channel);
  });

  it('cancela o callback pendente ao desmontar a tela', async () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeToCloudDatabaseChanges(onChange, ['weekly_demands'], 5);

    realtimeMocks.callbacks[0]?.();
    unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 15));

    expect(onChange).not.toHaveBeenCalled();
  });
});
