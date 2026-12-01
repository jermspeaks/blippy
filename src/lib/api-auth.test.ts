import { afterEach, describe, expect, it } from "vitest";
import { isAuthorizedRequest } from "./api-auth";

const TOKEN = "a-long-random-token";

function request(auth?: string) {
  return new Request("http://localhost/api/import", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });
}

afterEach(() => {
  delete process.env.IMPORT_API_TOKEN;
});

describe("import API auth", () => {
  it("fails closed when no server token is configured", () => {
    expect(isAuthorizedRequest(request(`Bearer ${TOKEN}`))).toBe(false);
  });

  it("rejects missing, malformed and wrong tokens", () => {
    process.env.IMPORT_API_TOKEN = TOKEN;
    expect(isAuthorizedRequest(request())).toBe(false);
    expect(isAuthorizedRequest(request(TOKEN))).toBe(false);
    expect(isAuthorizedRequest(request("Bearer "))).toBe(false);
    expect(isAuthorizedRequest(request("Bearer wrong-token"))).toBe(false);
  });

  it("accepts the matching bearer token", () => {
    process.env.IMPORT_API_TOKEN = TOKEN;
    expect(isAuthorizedRequest(request(`Bearer ${TOKEN}`))).toBe(true);
  });
});
