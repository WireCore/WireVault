import { getRandomValues } from 'expo-crypto';
import { BytesBlob, blobTakesNoBytes } from './bytesBlob';
import { localStorageShim } from './storage';

// What the client's stores take from the browser and Hermes lacks
// (docs/spikes/mobile.md, question 5): randomness (orgs, sends, uuid) and a
// synchronous localStorage (auto-lock minutes, recovery). index.js loads this
// before any screen and with it any store.
globalThis.crypto ??= { getRandomValues } as unknown as Crypto;
globalThis.localStorage ??= localStorageShim as unknown as Storage;
// The Sends (stores/sends.ts) seal into a Blob of bytes and stream a text's
// Blob; React Native's does neither. Expo's fetch reads any Blob-like body,
// and its `response.blob()` uses the global one.
if (blobTakesNoBytes()) globalThis.Blob = BytesBlob as unknown as typeof Blob;
// A Send's link (`shareLink` in lib/sendApi.ts) is resolved against the
// page's address. The API address is absolute here (the connected server),
// so the base only has to parse.
globalThis.location ??= { href: 'wirevault://app/' } as unknown as Location;
