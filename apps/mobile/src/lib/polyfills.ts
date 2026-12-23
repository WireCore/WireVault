import { getRandomValues } from 'expo-crypto';
import { localStorageShim } from './storage';

// What the client's stores take from the browser and Hermes lacks
// (docs/spikes/mobile.md, question 5): randomness (orgs, sends, uuid) and a
// synchronous localStorage (auto-lock minutes, recovery). index.js loads this
// before any screen and with it any store.
globalThis.crypto ??= { getRandomValues } as unknown as Crypto;
globalThis.localStorage ??= localStorageShim as unknown as Storage;
