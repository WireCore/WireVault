import { v7 } from 'uuid';

/// A new UUIDv7 in lowercase, the id format the server requires.
export const uuidv7 = () => v7().toLowerCase();
