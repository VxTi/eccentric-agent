import { type ReactNode, createContext, useContext } from 'react';
import { type UserInputRequest } from '../../lib/events/events';

export interface UserInputRequestContextInstance {
  request: UserInputRequest;
  requestId: string;
}

export const UserInputRequestContext = createContext<
  UserInputRequestContextInstance | undefined
>(undefined);

/**
 * Accesses the pending user input request provided by a
 * `UserInputRequestProvider` ancestor.
 *
 * @returns The current `UserInputRequestContextInstance` for reading and
 * dismissing the pending input request.
 */
export function useInputRequest(): UserInputRequest {
  const context = useContext(UserInputRequestContext);

  if (!context) {
    throw new Error(
      'useInputRequest must be used within a UserInputRequestProvider'
    );
  }
  return context.request;
}

export function UserInputRequestProvider({
  children,
  request,
  requestId,
}: {
  children: ReactNode;
  request: UserInputRequest;
  requestId: string;
}) {
  return (
    <UserInputRequestContext.Provider
      value={{
        request,
        requestId,
      }}
    >
      {children}
    </UserInputRequestContext.Provider>
  );
}
