import type { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import type { Database } from "@/types/database.types";
import { toPublicTenantConfig, type TenantConfigSource } from "@/lib/tenant/config";
import { getServerTenantConfig } from "@/lib/tenant/server";

export interface RequestSession {
  authenticated: boolean;
  /** Writes the session cookies that checking the session renewed, if any. */
  applyTo<T extends NextResponse>(response: T): T;
}

/**
 * Checks the incoming request's Supabase session. An expired access token is renewed here,
 * which replaces the refresh token too, so the caller must send the new cookies back with
 * `applyTo`: otherwise the browser keeps a used refresh token and can be signed out early.
 * `tenant` is where the tenant comes from (the proxy passes its signed headers);
 * defaults to the request.
 */
export async function readRequestSession(
  request: NextRequest,
  tenant: TenantConfigSource = request
): Promise<RequestSession> {
  const renewed: { name: string; value: string; options: Record<string, unknown> }[] = [];
  const renewedHeaders: Record<string, string> = {};
  const session = (authenticated: boolean): RequestSession => ({
    authenticated,
    applyTo(response) {
      // A failed renewal (two requests racing for one token) must not clear the browser's cookies.
      if (!authenticated) return response;
      for (const { name, value, options } of renewed) response.cookies.set(name, value, options);
      for (const [name, value] of Object.entries(renewedHeaders)) response.headers.set(name, value);
      return response;
    },
  });

  const config = toPublicTenantConfig(getServerTenantConfig(tenant));
  if (!config) return session(false);

  try {
    const supabase = createServerClient<Database>(config.url, config.anonKey, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookies, headers) => {
          renewed.push(...cookies.map(({ name, value, options }) => ({ name, value, options: { ...options } })));
          Object.assign(renewedHeaders, headers);
        },
      },
    });

    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    return session(Boolean(user) && !error);
  } catch {
    return session(false);
  }
}
