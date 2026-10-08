import { describe, it, expect } from 'vitest';
import {
  isTakeatConfigured,
  listTakeatRestaurants,
  listTakeatBrands,
  listTakeatReceivedNfes
} from '../../../server/takeatClient';

describe('Takeat API V1 credentials & connectivity', () => {
  it('confirms TAKEAT_API_KEY is present and validates read capability without modifying records', async () => {
    expect(isTakeatConfigured()).toBe(true);

    const restaurants = await listTakeatRestaurants();
    expect(Array.isArray(restaurants)).toBe(true);
    expect(restaurants.length).toBeGreaterThan(0);

    const targetRestaurant = restaurants.find((item) => item.id === 40695) || restaurants[0];
    expect(targetRestaurant).toBeDefined();
    expect(String(targetRestaurant.id).length).toBeGreaterThan(0);

    const brands = await listTakeatBrands(targetRestaurant.id);
    expect(Array.isArray(brands)).toBe(true);
    expect(brands.length).toBeGreaterThan(0);

    const nfes = await listTakeatReceivedNfes({
      restaurantId: targetRestaurant.id,
      startDate: '2026-10-08T00:00:00-03:00',
      endDate: '2026-10-31T23:59:59-03:00',
      pendente: true
    });
    expect(Array.isArray(nfes)).toBe(true);
  }, 20_000);
});
