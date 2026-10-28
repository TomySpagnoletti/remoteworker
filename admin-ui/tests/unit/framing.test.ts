import { describe, expect, it } from "vitest"
import { contentSecurityPolicy, SECURITY_HEADERS } from "@/lib/security-headers"
import { framingProblems } from "../support/framing"

const headers = (...policies: string[]) => [{ name: "X-Frame-Options", value: "DENY" }, ...policies.map((value) => ({ name: "Content-Security-Policy", value }))]

describe("framingProblems", () => {
  it("accepts the static policy and the policy of the proxy", () => {
    expect(framingProblems(SECURITY_HEADERS.map(({ key, value }) => ({ name: key, value })))).toEqual([])
    expect(framingProblems(headers(contentSecurityPolicy({ nonce: "bm9uY2U=", vncSource: "wss://*.example.ts.net:6080", development: false })))).toEqual([])
    expect(framingProblems(headers("default-src 'self'; FRAME-ANCESTORS 'NONE'"))).toEqual([])
  })

  it("refuses a second frame-ancestors directive, which the browser ignores after the first", () => {
    expect(framingProblems(headers("frame-ancestors *; frame-ancestors 'none'"))).toEqual([`frame-ancestors must be exactly ["frame-ancestors 'none'"], got ["frame-ancestors *","frame-ancestors 'none'"]`])
    expect(framingProblems(headers("frame-ancestors 'none'; Frame-Ancestors *"))).toEqual([`frame-ancestors must be exactly ["frame-ancestors 'none'"], got ["frame-ancestors 'none'","frame-ancestors *"]`])
  })

  it("refuses any source besides 'none', and a policy without frame-ancestors", () => {
    expect(framingProblems(headers("frame-ancestors 'none' https://example.test"))).toEqual([`frame-ancestors must be exactly ["frame-ancestors 'none'"], got ["frame-ancestors 'none' https://example.test"]`])
    expect(framingProblems(headers("frame-ancestors 'self'"))).toEqual([`frame-ancestors must be exactly ["frame-ancestors 'none'"], got ["frame-ancestors 'self'"]`])
    expect(framingProblems(headers("default-src 'self'"))).toEqual([`frame-ancestors must be exactly ["frame-ancestors 'none'"], got []`])
  })

  it("refuses several policies, in separate headers or coalesced by commas in one", () => {
    expect(framingProblems(headers("frame-ancestors 'none'", "frame-ancestors 'none'"))).toEqual(["exactly one Content-Security-Policy header expected, got 2"])
    expect(framingProblems(headers("frame-ancestors 'none', default-src 'self'; frame-ancestors 'none'"))[0]).toMatch(/^the Content-Security-Policy header holds several policies/)
    expect(framingProblems(headers())).toEqual(["exactly one Content-Security-Policy header expected, got 0"])
  })

  it("requires X-Frame-Options DENY exactly once", () => {
    const policy = { name: "content-security-policy", value: "frame-ancestors 'none'" }
    expect(framingProblems([policy])).toEqual(['X-Frame-Options must be DENY exactly once, got []'])
    expect(framingProblems([policy, { name: "x-frame-options", value: "SAMEORIGIN" }])).toEqual(['X-Frame-Options must be DENY exactly once, got ["SAMEORIGIN"]'])
    expect(framingProblems([policy, { name: "x-frame-options", value: "DENY" }, { name: "x-frame-options", value: "DENY" }])).toEqual(['X-Frame-Options must be DENY exactly once, got ["DENY","DENY"]'])
  })
})
