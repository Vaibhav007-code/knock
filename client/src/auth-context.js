import { createContext, useContext } from 'react';

export const AuthContext = createContext({ required: false, logout: async () => {} });

export function useAuth() {
  return useContext(AuthContext);
}
