"use client";

import { appBaseUrl } from "@/lib/site";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  type ReactNode,
} from "react";
import { createClient } from "@/lib/supabase/client";
import { trackAuthEvent } from "@/lib/analytics/client";
import type { User } from "@supabase/supabase-js";

export interface AppUser {
  id: string;
  $id: string; // compatibility alias
  email: string;
  name: string;
  emailVerification: boolean;
  labels: string[];
  app_metadata: Record<string, any>;
  user_metadata: Record<string, any>;
  prefs?: Record<string, any>;
  rawUser: User;
}

interface AuthContextType {
  user: AppUser | null;
  loading: boolean;
  login: (email: string, password: string, captchaToken?: string) => Promise<AppUser | null>;
  register: (email: string, password: string, name: string, captchaToken?: string) => Promise<void>;
  /** Re-read the account (e.g. after email verification) and update the context. */
  refresh: () => Promise<AppUser | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

function mapSupabaseUser(u: User | null): AppUser | null {
  if (!u) return null;
  const isVerified = !!(u.email_confirmed_at || u.user_metadata?.email_verified);
  const isAdmin = u.app_metadata?.role === "admin";
  const name =
    u.user_metadata?.name ||
    u.user_metadata?.full_name ||
    u.email?.split("@")[0] ||
    "";

  return {
    id: u.id,
    $id: u.id,
    email: u.email || "",
    name,
    emailVerification: isVerified,
    labels: isAdmin ? ["admin"] : [],
    app_metadata: u.app_metadata || {},
    user_metadata: u.user_metadata || {},
    prefs: u.user_metadata?.prefs || {},
    rawUser: u,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);


  const getUser = useCallback(async () => {
    try {
      const supabase = createClient();
      const { data: { user: su }, error } = await supabase.auth.getUser();
      if (error || !su) {
        setUser(null);
        return null;
      }
      const mapped = mapSupabaseUser(su);
      setUser(mapped);
      return mapped;
    } catch {
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  // The first read of a page comes from the session the browser already holds (no request); asking the sign-in service on every page
  // would spend its small per-address allowance (shared by sign-up and sign-in) long before a room of phones finished loading.
  // A real check still happens where it matters: every API call is verified on the server, and `refresh` below asks the service.
  const readStoredSession = useCallback(async () => {
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      setUser(session?.user ? mapSupabaseUser(session.user) : null);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const supabase = createClient();
    void readStoredSession();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        setUser(mapSupabaseUser(session.user));
      } else {
        setUser(null);
      }
      setLoading(false);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [readStoredSession]);

  const login = async (email: string, password: string, captchaToken?: string) => {
    const supabase = createClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
      options: { captchaToken },
    });
    if (error) throw error;
    const mapped = mapSupabaseUser(data.user);
    setUser(mapped);
    try { trackAuthEvent("login"); } catch { /* analytics never changes a sign-in */ }
    return mapped;
  };

  const register = async (email: string, password: string, name: string, captchaToken?: string) => {
    const supabase = createClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { name, full_name: name },
        emailRedirectTo: `${appBaseUrl()}/verify`,
        captchaToken,
      },
    });
    if (error) throw error;
    const mapped = mapSupabaseUser(data.user);
    setUser(mapped);
    try { trackAuthEvent("signup"); } catch { /* analytics never changes a sign-up */ }
  };

  const logout = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout, refresh: getUser }}>
      {children}
    </AuthContext.Provider>
  );
}

/** The signed-in customer, or null: never throws outside a provider (a public component that only chooses a button by it, and the tests that render it alone). */
export function useOptionalUser(): AppUser | null {
  return useContext(AuthContext)?.user ?? null;
}

export function useUser() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useUser must be used within an AuthProvider");
  }
  return context;
}
