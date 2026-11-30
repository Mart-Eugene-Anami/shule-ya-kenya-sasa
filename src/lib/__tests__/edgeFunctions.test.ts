import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));

import { invokeEdgeFunction } from "../edgeFunctions";

const httpError = (body: unknown, message = "Edge Function returned a non-2xx status code") => ({
  message,
  context: { json: () => Promise.resolve(body) },
});

describe("invokeEdgeFunction", () => {
  beforeEach(() => invoke.mockReset());

  it("returns the data on success", async () => {
    invoke.mockResolvedValue({ data: { success: true, schoolId: "s1" }, error: null });
    await expect(invokeEdgeFunction("create-admin-user", { a: 1 })).resolves.toEqual({ success: true, schoolId: "s1" });
    expect(invoke).toHaveBeenCalledWith("create-admin-user", { body: { a: 1 } });
  });

  it("surfaces the server's own message instead of the generic non-2xx text", async () => {
    invoke.mockResolvedValue({ data: null, error: httpError({ success: false, error: "The email x@y.com is already registered." }) });
    await expect(invokeEdgeFunction("create-user", {})).rejects.toThrow("The email x@y.com is already registered.");
  });

  it("falls back to the generic message when the error body is not JSON", async () => {
    invoke.mockResolvedValue({
      data: null,
      error: { message: "Edge Function returned a non-2xx status code", context: { json: () => Promise.reject(new Error("not json")) } },
    });
    await expect(invokeEdgeFunction("create-user", {})).rejects.toThrow("non-2xx");
  });

  it("treats { success: false } with a 200 status as a failure", async () => {
    invoke.mockResolvedValue({ data: { success: false, error: "Nope" }, error: null });
    await expect(invokeEdgeFunction("create-teacher", {})).rejects.toThrow("Nope");
  });
});
