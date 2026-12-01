import { describe, expect, test, vi } from "vitest";
import { cachedRead } from "./d1-cache.ts";
import type { Db } from "./db/index.ts";
import { forgetModuleState } from "./module-state.ts";

const db = {} as Db;

describe("cachedRead", () => {
  type Read<T> = (db: Db) => Promise<T>;
  const counting = <T>(rows: T) => vi.fn<Read<T>>(async () => rows);

  test("one call forgets every cache it made, including ones added later", async () => {
    const priceRows = counting(["price"]);
    const providerRows = counting(["provider"]);
    const prices = cachedRead("prices", priceRows, () => []);
    const providers = cachedRead("providers", providerRows, () => []);

    await prices.load(db);
    await providers.load(db);
    await prices.load(db);
    expect(priceRows).toHaveBeenCalledTimes(1);
    expect(providerRows).toHaveBeenCalledTimes(1);

    forgetModuleState();

    await prices.load(db);
    await providers.load(db);
    expect(priceRows).toHaveBeenCalledTimes(2);
    expect(providerRows).toHaveBeenCalledTimes(2);
  });

  test("a cache still forgets on its own, after an operator changes its rows", async () => {
    const rows = counting(["old"]);
    const cache = cachedRead("rows", rows, () => []);

    expect(await cache.load(db)).toEqual(["old"]);
    cache.forget();
    expect(await cache.load(db)).toEqual(["old"]);
    expect(rows).toHaveBeenCalledTimes(2);
  });
});
