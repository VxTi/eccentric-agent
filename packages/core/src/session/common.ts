import { v7 as uuid } from 'uuid';

export type SessionId = string & { readonly __tag: unique symbol };

export function createSessionId(id?: SessionId): SessionId {
  return id ?? <SessionId>uuid();
}
