import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { clearStoredSession, getStoredSession, login as loginRequest, logout as logoutRequest, storeSession } from "../api/client.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(() => getStoredSession());

  const signIn = useCallback(async (identifier) => {
    const response = await loginRequest(identifier);
    const nextSession = { access: response.access, refresh: response.refresh, user: response.user };
    storeSession(nextSession);
    setSession(nextSession);
    return nextSession.user;
  }, []);

  const signOut = useCallback(async () => {
    await logoutRequest();
    clearStoredSession();
    setSession(null);
  }, []);

  const value = useMemo(() => ({
    user: session?.user || null,
    isAuthenticated: Boolean(session?.access && session?.user),
    signIn,
    signOut,
  }), [session, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider.");
  return context;
}

