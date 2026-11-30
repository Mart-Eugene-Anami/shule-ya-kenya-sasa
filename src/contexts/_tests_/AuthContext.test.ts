/**
 * AuthContext tests
 *
 * Focus: the security model. Role and school come only from the profiles table,
 * user_metadata is never trusted, and a signed-in user without a usable profile is
 * reported with a clear reason instead of being given a default role.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import React from "react";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signOutClient: vi.fn(),
  maybeSingle: vi.fn(),
  signIn: vi.fn(),
  signOutService: vi.fn(),
  authCallback: null as null | ((event: string, session: any) => void),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: mocks.getSession,
      onAuthStateChange: mocks.onAuthStateChange,
      signOut: mocks.signOutClient,
    },
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: mocks.maybeSingle,
    })),
  },
}));

vi.mock("@/services/authService", () => ({
  signIn: mocks.signIn,
  signOut: mocks.signOutService,
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { AuthProvider, useAuth, AccountSetupError } from "../AuthContext";

const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;

const sessionFor = (id: string, metadataRole?: string) => ({
  access_token: "t",
  user: { id, email: `${id}@x.com`, user_metadata: metadataRole ? { role: metadataRole } : {} },
});

const profile = (over: Record<string, any> = {}) => ({
  id: "u1",
  name: "Test User",
  email: "u1@x.com",
  role: "teacher",
  school_id: "school-1",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authCallback = null;
  mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
  mocks.onAuthStateChange.mockImplementation((cb: any) => {
    mocks.authCallback = cb;
    return { data: { subscription: { unsubscribe: vi.fn() } } };
  });
  mocks.signOutClient.mockResolvedValue({ error: null });
  mocks.signOutService.mockResolvedValue(undefined);
});

describe("AuthContext profile loading", () => {
  it("is signed out with no error when there is no session", async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(result.current.profileError).toBeNull();
  });

  it("takes role and school from the profile", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1") }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: profile(), error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).not.toBeNull());

    expect(result.current.user).toMatchObject({ id: "u1", role: "teacher", schoolId: "school-1" });
    expect(result.current.profileError).toBeNull();
  });

  it("ignores user_metadata: a student whose metadata says super_admin stays a student", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1", "super_admin") }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: profile({ role: "student" }), error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).not.toBeNull());

    expect(result.current.user?.role).toBe("student");
    expect(result.current.isAuthorized(["super_admin"])).toBe(false);
  });

  it("gives super admins no school even if their profile row has one", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1") }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: profile({ role: "super_admin", school_id: "school-9" }), error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).not.toBeNull());

    expect(result.current.user).toMatchObject({ role: "super_admin", schoolId: null });
  });

  it("reports missing_profile instead of inventing a user from metadata", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1", "school_admin") }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.user).toBeNull();
    expect(result.current.profileError).toBe("missing_profile");
  });

  it("reports invalid_role for unknown roles (e.g. the legacy 'admin') instead of defaulting to student", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1") }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: profile({ role: "admin" }), error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.user).toBeNull();
    expect(result.current.profileError).toBe("invalid_role");
  });

  it("reports fetch_failed when the profile query errors", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1") }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: null, error: { message: "boom" } });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.user).toBeNull();
    expect(result.current.profileError).toBe("fetch_failed");
  });

  it("refreshProfile retries after a failure (failures are not cached)", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1") }, error: null });
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "boom" } });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.profileError).toBe("fetch_failed"));

    mocks.maybeSingle.mockResolvedValueOnce({ data: profile(), error: null });
    await act(async () => { await result.current.refreshProfile(); });

    expect(result.current.profileError).toBeNull();
    expect(result.current.user?.role).toBe("teacher");
  });

  it("clears everything on SIGNED_OUT", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: sessionFor("u1") }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: profile(), error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.user).not.toBeNull());

    act(() => { mocks.authCallback?.("SIGNED_OUT", null); });

    expect(result.current.user).toBeNull();
    expect(result.current.session).toBeNull();
  });
});

describe("AuthContext login", () => {
  it("signs in and loads the profile", async () => {
    mocks.signIn.mockResolvedValue({ data: { session: sessionFor("u1"), user: { id: "u1" } }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: profile(), error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { await result.current.login("a@b.com", "pw"); });

    expect(result.current.user?.role).toBe("teacher");
  });

  it("throws AccountSetupError and signs out when the password is right but there is no profile", async () => {
    mocks.signIn.mockResolvedValue({ data: { session: sessionFor("u1"), user: { id: "u1" } }, error: null });
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    let thrown: unknown;
    await act(async () => {
      try { await result.current.login("a@b.com", "pw"); } catch (e) { thrown = e; }
    });

    expect(thrown).toBeInstanceOf(AccountSetupError);
    expect((thrown as AccountSetupError).reason).toBe("missing_profile");
    expect(mocks.signOutClient).toHaveBeenCalled();
  });

  it("rethrows credential errors from signIn", async () => {
    const authError = new Error("Invalid login credentials");
    mocks.signIn.mockResolvedValue({ data: { user: null, session: null }, error: authError });

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));

    let thrown: unknown;
    await act(async () => {
      try { await result.current.login("a@b.com", "bad"); } catch (e) { thrown = e; }
    });

    expect(thrown).toBe(authError);
  });
});
