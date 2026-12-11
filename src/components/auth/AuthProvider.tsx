"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { usePathname } from "next/navigation";
import type { User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { signOutAndRedirect } from "@/lib/auth/clientSession";
import { isPublicAuthPath } from "@/lib/auth/publicRoutes";
import {
  displayRoleName,
  parseJoinedRole,
  userHasPermission,
} from "@/lib/auth/routePermissions";
import {
  fetchProfileQueryRow,
  toUserProfile,
  type ProfileQueryRow,
} from "@/lib/auth/profile";
import {
  isAdminRole,
  type PermissionKey,
  type UserProfile,
} from "@/types/database.types";

interface AuthContextValue {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  ready: boolean;
  isAdmin: boolean;
  displayName: string;
  roleName: string;
  email: string;
  can: (permission: PermissionKey) => boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function redirectToLogin(pathname: string) {
  if (typeof window === "undefined" || isPublicAuthPath(pathname)) return;
  // `next dev` with UI_LAB_OPEN=true (src/lib/features/uiStandard.ts): the UI lab without signing in.
  if (pathname === "/dev/ui-lab" && document.documentElement.hasAttribute("data-ui-lab-open")) return;
  // The same for the assistant avatar review (AST-2 screenshots).
  if (pathname === "/settings/dev/avatar" && document.documentElement.hasAttribute("data-ui-lab-open")) return;
  const path = `${pathname}${window.location.search}`;
  const next = pathname && pathname !== "/" ? `?next=${encodeURIComponent(path)}` : "";
  window.location.replace(`/login${next}`);
}

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [roleName, setRoleName] = useState("");
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);

  const clearAuthState = useCallback(() => {
    setUser(null);
    setProfile(null);
    setDisplayName("");
    setRoleName("");
  }, []);

  const loadProfile = useCallback(
    async (nextUser: User) => {
      // /update-password, /auth/set-password (and friends) manage their own
      // session lifecycle around a one-time invite/recovery token
      // (see openLinkFromUrl). A profile-fetch hiccup there must not
      // force-sign-out and hard-redirect to /login mid-flow — that's what
      // was stranding invited/reset users and burning their one-time link.
      // Read the path fresh (not from a closed-over `pathname`) since the
      // onAuthStateChange subscription below is set up once on mount.
      const onPublicAuthPath =
        typeof window !== "undefined" && isPublicAuthPath(window.location.pathname);

      const { row, error } = await fetchProfileQueryRow(supabase, nextUser.id);

      if (error || !row) {
        console.warn("[auth] Profile missing or fetch failed:", error);
        if (onPublicAuthPath) {
          clearAuthState();
          return false;
        }
        await signOutAndRedirect("/login?error=no_profile");
        return false;
      }

      const data = row as ProfileQueryRow;

      if (data.is_active === false) {
        if (onPublicAuthPath) {
          clearAuthState();
          return false;
        }
        await signOutAndRedirect("/login?error=account_inactive");
        return false;
      }

      const joined = parseJoinedRole(data.roles);
      const resolvedFullName =
        (typeof data.full_name === "string" ? data.full_name.trim() : "") ||
        (typeof nextUser.user_metadata?.full_name === "string"
          ? nextUser.user_metadata.full_name.trim()
          : "") ||
        nextUser.email?.split("@")[0] ||
        "";

      setUser(nextUser);
      setRoleName(displayRoleName(joined.name));
      setDisplayName(resolvedFullName);
      setProfile(toUserProfile(data));
      return true;
    },
    [clearAuthState]
  );

  useEffect(() => {
    let active = true;

    void (async () => {
      setLoading(true);

      const {
        data: { user: currentUser },
        error,
      } = await supabase.auth.getUser();

      if (!active) return;

      if (error || !currentUser) {
        clearAuthState();
        setLoading(false);
        setReady(true);
        return;
      }

      await loadProfile(currentUser);

      if (active) {
        setLoading(false);
        setReady(true);
      }
    })();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      const nextUser = session?.user ?? null;

      if (event === "SIGNED_OUT" || !nextUser) {
        clearAuthState();
        return;
      }

      await loadProfile(nextUser);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [clearAuthState, loadProfile]);

  useEffect(() => {
    if (!ready || loading) return;
    if (!user) {
      redirectToLogin(pathname);
    }
  }, [ready, loading, user, pathname]);

  const refresh = useCallback(async () => {
    const {
      data: { user: currentUser },
      error,
    } = await supabase.auth.getUser();

    if (error || !currentUser) {
      clearAuthState();
      return;
    }

    await loadProfile(currentUser);
  }, [clearAuthState, loadProfile]);

  const signOut = useCallback(async () => {
    clearAuthState();
    await signOutAndRedirect("/login");
  }, [clearAuthState]);

  const value = useMemo<AuthContextValue>(() => {
    const isAdmin = isAdminRole(profile?.role);

    return {
      user,
      profile,
      loading,
      ready,
      isAdmin,
      displayName,
      roleName,
      email: profile?.email || user?.email || "",
      can: (permission) => Boolean(user && userHasPermission(profile, permission)),
      refresh,
      signOut,
    };
  }, [user, profile, loading, ready, displayName, roleName, refresh, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth AuthProvider daxilində istifadə olunmalıdır");
  }
  return context;
}
