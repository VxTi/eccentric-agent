import {
  type ReactNode,
  createContext,
  useContext,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { type UserInputRequest } from '../../lib/events/events';

export interface UserInputRequestContextInstance {
  request: UserInputRequest;
  requestId: string;
  textInput: string;
  setTextInput: Dispatch<SetStateAction<string>>;
  textInputOffset: number;
  setTextInputOffset: Dispatch<SetStateAction<number>>;
  activeIndices: Map<number, boolean>;
  setActiveIndices: Dispatch<SetStateAction<Map<number, boolean>>>;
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
export function useInputRequest() {
  const context = useContext(UserInputRequestContext);

  if (!context) {
    throw new Error(
      'useInputRequest must be used within a UserInputRequestProvider'
    );
  }
  return context;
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
  const [textInput, setTextInput] = useState<string>('');
  const [textInputOffset, setTextInputOffset] = useState(0);
  const [activeIndices, setActiveIndices] = useState(
    new Map<number, boolean>()
  );

  return (
    <UserInputRequestContext.Provider
      value={{
        request,
        requestId,
        textInput,
        setTextInput,
        textInputOffset,
        setTextInputOffset,
        activeIndices,
        setActiveIndices,
      }}
    >
      {children}
    </UserInputRequestContext.Provider>
  );
}
